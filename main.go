package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type State struct {
	URL        string    `json:"url"`
	Title      string    `json:"title"`
	Source     int       `json:"source_id"`
	Controller int       `json:"controller_id"`
	Offset     float64   `json:"offset_seconds"`
	Started    time.Time `json:"started_at"`
	Paused     bool      `json:"paused"`
}
type Message struct {
	Type    string          `json:"type"`
	Event   string          `json:"event"`
	URL     string          `json:"url"`
	Title   string          `json:"title"`
	Target  int             `json:"to_user_id"`
	Offset  float64         `json:"offset_seconds"`
	Kind    string          `json:"kind"`
	Payload json.RawMessage `json:"payload"`
}
type Peer struct {
	ID   int    `json:"id"`
	Name string `json:"nickname"`
	out  chan []byte
	conn *websocket.Conn
}
type Room struct {
	Members map[int]*Peer
	State   *State
	Owner   int
}

var mu sync.Mutex
var rooms = map[string]*Room{}
var serial int
var allowed = flag.String("origin", "", "additional allowed UI origin (e.g. https://watch.example.com)")
var upgrade = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool {
	o := r.Header.Get("Origin")
	u, err := url.Parse(o)
	return o == "" || o == *allowed || (err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host == r.Host)
}}
var local = regexp.MustCompile("^p2p:([1-9][0-9]*):[a-f0-9]{32}:[1-9][0-9]{0,14}:(mp4|webm)$")

func (p *Peer) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	select {
	case p.out <- b:
	default:
		p.conn.Close()
	}
}
func (r *Room) broadcast() {
	users := []*Peer{}
	for _, p := range r.Members {
		users = append(users, p)
	}
	for _, p := range users {
		p.send(map[string]any{"type": "room", "users": users, "owner_id": r.Owner, "now_playing": r.State})
	}
}
func (r *Room) handle(p *Peer, m Message) bool {
	s := r.State
	if m.Type == "watch-signal" {
		target := r.Members[m.Target]
		if target == nil || target == p || s == nil || s.URL != m.URL || len(m.Payload) > 32768 {
			return false
		}
		switch m.Kind {
		case "hello", "offer", "answer", "ice", "bye":
		default:
			return false
		}
		target.send(map[string]any{"type": m.Type, "from_user_id": p.ID, "url": m.URL, "kind": m.Kind, "payload": m.Payload})
		return true
	}
	if m.Type != "video" {
		return false
	}
	now := time.Now()
	if s == nil {
		if m.Event != "play" || r.Owner != p.ID || len(m.Title) > 512 || len(m.URL) > 2048 {
			return false
		}
		match := local.FindStringSubmatch(m.URL)
		u, err := url.Parse(m.URL)
		if !(match != nil && match[1] == strconv.Itoa(p.ID)) && !(err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil) {
			return false
		}
		r.State = &State{URL: m.URL, Source: p.ID, Title: m.Title, Started: now}
	} else {
		if s.URL != m.URL || (s.Source != p.ID && !(m.Event == "seek" && s.Controller == p.ID)) {
			return false
		}
		switch m.Event {
		case "grant":
			if m.Target != 0 && (r.Members[m.Target] == nil || m.Target == p.ID) {
				return false
			}
			s.Controller = m.Target
		case "seek":
			if m.Offset < 0 || m.Offset > 604800 {
				return false
			}
			s.Offset = m.Offset
			s.Started = now
		case "pause":
			if !s.Paused {
				s.Offset += now.Sub(s.Started).Seconds()
				s.Paused = true
			}
		case "play":
			if s.Paused {
				s.Started = now
				s.Paused = false
			}
		case "stop":
			r.State = nil
		default:
			return false
		}
	}
	r.broadcast()
	return true
}
func socket(w http.ResponseWriter, req *http.Request) {
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	key := req.URL.Query().Get("room")
	if name == "" || len([]rune(name)) > 32 || (key != "" && len(key) != 32) {
		http.Error(w, "invalid room or name", 400)
		return
	}
	c, err := upgrade.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	defer c.Close()
	mu.Lock()
	serial++
	p := &Peer{serial, name, make(chan []byte, 128), c}
	if key == "" {
		var b [16]byte
		rand.Read(b[:])
		key = hex.EncodeToString(b[:])
		rooms[key] = &Room{Members: map[int]*Peer{}, Owner: p.ID}
	}
	r := rooms[key]
	if r == nil || len(r.Members) >= 20 {
		mu.Unlock()
		c.WriteJSON(map[string]string{"type": "error", "message": "房间不存在或人数已满"})
		return
	}
	r.Members[p.ID] = p
	p.send(map[string]any{"type": "welcome", "id": p.ID, "room": key})
	r.broadcast()
	mu.Unlock()
	defer func() {
		mu.Lock()
		defer mu.Unlock()
		delete(r.Members, p.ID)
		close(p.out)
		if len(r.Members) == 0 {
			delete(rooms, key)
			return
		}
		if r.Owner == p.ID {
			r.State = nil
			r.Owner = 0
			for id := range r.Members {
				if r.Owner == 0 || id < r.Owner {
					r.Owner = id
				}
			}
		} else if r.State != nil && r.State.Controller == p.ID {
			r.State.Controller = 0
		}
		r.broadcast()
	}()
	go func() {
		defer c.Close()
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case data, ok := <-p.out:
				if !ok {
					return
				}
				c.SetWriteDeadline(time.Now().Add(8 * time.Second))
				if c.WriteMessage(websocket.TextMessage, data) != nil {
					return
				}
			case <-ticker.C:
				if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					return
				}
			}
		}
	}()
	c.SetReadLimit(65536)
	renew := func(string) error { return c.SetReadDeadline(time.Now().Add(60 * time.Second)) }
	renew("")
	c.SetPongHandler(renew)
	for {
		var m Message
		if c.ReadJSON(&m) != nil {
			return
		}
		mu.Lock()
		if !r.handle(p, m) {
			p.send(map[string]string{"type": "error", "message": "权限不足或请求无效"})
		}
		mu.Unlock()
	}
}
func main() {
	addr := flag.String("listen", "127.0.0.1:8092", "listen address")
	dir := flag.String("web", "public", "frontend directory")
	flag.Parse()
	http.HandleFunc("/ws", socket)
	http.Handle("/", http.FileServer(http.Dir(*dir)))
	log.Print("Listening on ", *addr)
	log.Fatal((&http.Server{Addr: *addr, ReadHeaderTimeout: 5 * time.Second}).ListenAndServe())
}
