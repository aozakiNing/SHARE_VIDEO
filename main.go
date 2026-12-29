package main

import (
	"crypto/rand"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

//go:embed public
var frontend embed.FS

var roomCapacity = flag.Int("max-members", 0, "optional per-room connection limit, including host (0 = unlimited)")
var iceServers = json.RawMessage(`[]`)

type State struct {
	Buffers         map[int]int `json:"buffers,omitempty"`
	Countdown       int64       `json:"countdown,omitempty"`
	Manual          bool        `json:"manual,omitempty"`
	progressPending bool
	Preparing       bool `json:"preparing,omitempty"`
	abr             *adaptation
	SeekID          int         `json:"seek_id,omitempty"`
	SourceKbps      int         `json:"source_kbps,omitempty"`
	Tracks          []*Subtitle `json:"tracks,omitempty"`
	upload          *Subtitle
	VerifyKey       string    `json:"verify_key,omitempty"`
	URL             string    `json:"url"`
	Title           string    `json:"title"`
	Source          int       `json:"source_id"`
	Controller      int       `json:"controller_id"`
	Offset          float64   `json:"offset_seconds"`
	Started         time.Time `json:"started_at"`
	Paused          bool      `json:"paused"`
}
type Message struct {
	Percent    int             `json:"percent"`
	SeekID     int             `json:"seek_id,omitempty"`
	Segment    int             `json:"segment"`
	Level      int             `json:"level"`
	SourceKbps int             `json:"source_kbps"`
	Prebuffer  bool            `json:"prebuffer"`
	Track      int             `json:"track"`
	Part       int             `json:"part"`
	Final      bool            `json:"final"`
	Data       string          `json:"data"`
	Type       string          `json:"type"`
	Event      string          `json:"event"`
	URL        string          `json:"url"`
	Title      string          `json:"title"`
	Target     int             `json:"to_user_id"`
	Offset     float64         `json:"offset_seconds"`
	Kind       string          `json:"kind"`
	Text       string          `json:"text"`
	VerifyKey  string          `json:"verify_key"`
	Payload    json.RawMessage `json:"payload"`
}
type Peer struct {
	ID        int    `json:"id"`
	Name      string `json:"nickname"`
	out       chan []byte
	conn      *websocket.Conn
	Compact   bool `json:"v2,omitempty"`
	Slot      int  `json:"slot"`
	lastChat  time.Time
	lastFetch [8]time.Time
}
type Room struct {
	Members map[int]*Peer
	State   *State
	Owner   int
	slots   []*Peer
}

var mu sync.Mutex
var rooms = map[string]*Room{}
var serial int
var allowed = flag.String("origin", "", "additional allowed UI origin (e.g. https://watch.example.com)")
var upgrade = websocket.Upgrader{EnableCompression: true, CheckOrigin: func(r *http.Request) bool {
	o := r.Header.Get("Origin")
	u, err := url.Parse(o)
	return o == "" || o == *allowed || (err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host == r.Host)
}}
var local = regexp.MustCompile("^p2p:([1-9][0-9]*):[a-f0-9]{32}:[1-9][0-9]{0,14}:(mp4|webm|svpack)$")

var sameFile = regexp.MustCompile("^sync:([1-9][0-9]*):[a-f0-9]{64}:[1-9][0-9]{0,14}:(mp4|webm)$")

func (p *Peer) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	p.enqueue(b)
}

func (p *Peer) enqueue(b []byte) {
	select {
	case p.out <- b:
	default:
		p.conn.Close()
	}
}

// Marshal once per wire format. A joining client needs the full roster;
// existing v2 clients already have it and only need the change.
func (r *Room) publish(delta map[string]any, joining *Peer) {
	var full, compact []byte
	for _, p := range r.Members {
		if p == joining || !p.Compact {
			if full == nil {
				users := make([]*Peer, 0, len(r.Members))
				for _, u := range r.Members {
					users = append(users, u)
				}
				full, _ = json.Marshal(map[string]any{"type": "room", "users": users,
					"owner_id": r.Owner, "now_playing": r.State, "server_ms": time.Now().UnixMilli()})
			}
			p.enqueue(full)
		} else {
			if compact == nil {
				delta["owner_id"] = r.Owner
				compact, _ = json.Marshal(delta)
			}
			p.enqueue(compact)
		}
	}
}

func (r *Room) multicast(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	for _, p := range r.Members {
		if p.Compact {
			p.enqueue(data)
		}
	}
}

func (r *Room) handle(p *Peer, m Message) bool {
	s := r.State
	if p.Compact {
		switch m.Type {
		case "quality", "buffered", "countdown":
			return r.adaptive(p, m)
		case "subtitle":
			return r.subtitle(p, m)
		case "clock":
			p.send(map[string]any{"type": "clock", "server_ms": time.Now().UnixMilli()})
			return true
		case "chat":
			body := strings.TrimSpace(m.Text)
			if body == "" || len([]rune(body)) > 200 || time.Since(p.lastChat) < time.Second {
				return false
			}
			p.lastChat = time.Now()
			r.multicast(map[string]any{"type": "chat", "from_user_id": p.ID, "text": body})
			return true
		}
	}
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
		syncFile := sameFile.FindStringSubmatch(m.URL)
		adaptive := match != nil && match[2] == "svpack"
		if adaptive && (!p.Compact || m.SourceKbps < 0) {
			return false
		}
		if match != nil {
			if match[1] != strconv.Itoa(p.ID) {
				return false
			}
			if p.Compact {
				key, err := base64.StdEncoding.DecodeString(m.VerifyKey)
				if err != nil || len(key) != 65 || key[0] != 4 {
					return false
				}
			} else {
				m.VerifyKey = ""
			}
		} else {
			m.VerifyKey = ""
			if syncFile != nil {
				if !p.Compact || syncFile[1] != strconv.Itoa(p.ID) {
					return false
				}
			} else if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
				return false
			}
		}
		r.State = &State{URL: m.URL, Source: p.ID, Title: m.Title, Started: now, VerifyKey: m.VerifyKey, Paused: syncFile != nil || (match != nil && p.Compact && m.Prebuffer)}
		if adaptive || (p.Compact && m.Prebuffer) {
			r.State.Preparing = true
			r.State.Buffers = map[int]int{}
			r.State.Manual = syncFile != nil
			r.State.abr = newAdaptation()
			r.State.SourceKbps = m.SourceKbps
			r.State.Paused = true
		}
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
			s.SeekID++
			s.Countdown = 0
			if s.Preparing {
				s.Buffers = map[int]int{}
			}
			if s.abr != nil {
				s.abr = newAdaptation()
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
				s.Preparing = false
				s.Buffers = nil
				s.Countdown = 0
				s.Started = now
				s.Paused = false
			}
		case "stop":
			r.State = nil
		default:
			return false
		}
	}
	r.publish(map[string]any{"type": "playback", "now_playing": r.State}, nil)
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
	p := &Peer{ID: serial, Name: name, out: make(chan []byte, 256), conn: c, Compact: req.URL.Query().Get("v") == "2"}
	if key == "" {
		var b [16]byte
		rand.Read(b[:])
		key = hex.EncodeToString(b[:])
		rooms[key] = &Room{Members: map[int]*Peer{}, Owner: p.ID}
	}
	r := rooms[key]
	if r == nil || (*roomCapacity > 0 && len(r.Members) >= *roomCapacity) {
		mu.Unlock()
		c.WriteJSON(map[string]string{"type": "error", "message": "房间不存在或人数已满"})
		return
	}
	p.Slot = len(r.slots)
	r.slots = append(r.slots, p)
	r.Members[p.ID] = p
	r.progress()
	p.send(map[string]any{"type": "welcome", "id": p.ID, "room": key, "capacity": *roomCapacity, "ice_servers": iceServers})
	r.publish(map[string]any{"type": "member", "joined": p}, p)
	mu.Unlock()
	defer func() {
		mu.Lock()
		defer mu.Unlock()
		// Fill a gap with the last member. Avoid rebuilding the whole tree on leave.
		last := len(r.slots) - 1
		moved := r.slots[last]
		r.slots[p.Slot] = moved
		moved.Slot = p.Slot
		r.slots[last] = nil
		r.slots = r.slots[:last]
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
		if r.State != nil && r.State.abr != nil {
			delete(r.State.abr.votes, p.ID)
			delete(r.State.Buffers, p.ID)
			r.progress()
		}
		delta := map[string]any{"type": "member", "left": p.ID}
		if moved != p {
			delta["moved"] = moved
		}
		r.publish(delta, nil)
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
				c.EnableWriteCompression(len(data) > 1024)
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
			if m.Type == "subtitle" {
				p.send(map[string]string{"type": "error", "message": "字幕请求失败，请检查文件或稍后重试"})
			} else if m.Type == "chat" {
				p.send(map[string]string{"type": "error", "message": "请每秒最多发送一条消息，限 200 字"})
			} else if !p.Compact || m.Type != "watch-signal" {
				p.send(map[string]string{"type": "error", "message": "权限不足或请求无效"})
			}
		}
		mu.Unlock()
	}
}
func main() {
	addr := flag.String("listen", "127.0.0.1:8092", "listen address, e.g. [::]:8443")
	dir := flag.String("web", "", "override embedded frontend with this directory")
	cert := flag.String("tls-cert", "", "TLS certificate chain (PEM)")
	key := flag.String("tls-key", "", "TLS private key (PEM)")
	ice := flag.String("ice", "", "path to public RTCIceServer JSON array (default: host candidates only)")
	input := flag.String("prepare", "", "prepare local video using ffmpeg, then exit")
	output := flag.String("output", "low-bandwidth.mp4", "new MP4 or adaptive .svpack path for -prepare")
	rate := flag.Int("video-kbps", 360, "video bitrate for -prepare, excluding 64 kbps audio")
	flag.Parse()
	if *input != "" {
		if err := prepare(*input, *output, *rate); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *roomCapacity < 0 || (*cert == "") != (*key == "") {
		log.Fatal("invalid max-members or incomplete TLS configuration")
	}
	if *ice != "" {
		data, err := os.ReadFile(*ice)
		if err != nil {
			log.Fatal(err)
		}
		var servers []map[string]any
		if json.Unmarshal(data, &servers) != nil || servers == nil || len(data) > 16384 {
			log.Fatal("invalid ICE configuration")
		}
		iceServers = data
	}
	assets, err := fs.Sub(frontend, "public")
	if err != nil {
		log.Fatal(err)
	}
	if *dir != "" {
		assets = os.DirFS(*dir)
	}
	http.HandleFunc("/ws", socket)
	http.Handle("/", http.FileServer(http.FS(assets)))
	server := &http.Server{Addr: *addr, ReadHeaderTimeout: 5 * time.Second}
	if *cert != "" {
		log.Print("Listening on https://", *addr)
		log.Fatal(server.ListenAndServeTLS(*cert, *key))
	}
	log.Print("Listening on http://", *addr)
	log.Fatal(server.ListenAndServe())
}
