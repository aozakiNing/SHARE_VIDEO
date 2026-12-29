package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestHundredViewers(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(socket))
	defer server.Close()
	type frame struct {
		Type  string
		Users []Peer
		Room  string
		ID    int
		Left  int
		Owner int    `json:"owner_id"`
		State *State `json:"now_playing"`
		Text  string
	}
	read := func(c *websocket.Conn, kind string) frame {
		t.Helper()
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		var msg frame
		if err := c.ReadJSON(&msg); err != nil || msg.Type != kind {
			t.Fatalf("want %s, got %s: %v", kind, msg.Type, err)
		}
		return msg
	}
	send := func(c *websocket.Conn, m Message) {
		t.Helper()
		if err := c.WriteJSON(m); err != nil {
			t.Fatal(err)
		}
	}
	var key string
	dial := func() *websocket.Conn {
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?v=2&name=test&room="+key, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	host := dial()
	welcome := read(host, "welcome")
	key = welcome.Room
	read(host, "room")
	var viewers []*websocket.Conn
	var first int
	for i := 0; i < 100; i++ {
		c := dial()
		viewers = append(viewers, c)
		id := read(c, "welcome").ID
		if i == 0 {
			first = id
		}
		if len(read(c, "room").Users) != i+2 || read(host, "member").Users != nil {
			t.Fatal("bad join snapshot or delta")
		}
	}
	extra := dial()
	read(extra, "welcome")
	if len(read(extra, "room").Users) != 102 {
		t.Fatal("unexpected limit")
	}
	read(host, "member")
	extra.Close()
	read(host, "member")
	const url = "https://video.example/test.mp4"
	send(host, Message{Type: "video", Event: "play", URL: url})
	read(host, "playback")
	send(host, Message{Type: "video", Event: "seek", URL: url, Offset: 60})
	read(host, "playback")
	for i, c := range viewers {
		for j := i + 1; j < 100; j++ {
			read(c, "member")
		}
		read(c, "member")
		read(c, "member")
		read(c, "playback")
		m := read(c, "playback")
		if m.Users != nil || m.State.Offset != 60 {
			t.Fatal("seek delta")
		}
	}
	send(viewers[0], Message{Type: "chat", Text: "  hello  "})
	for _, c := range append(viewers, host) {
		if read(c, "chat").Text != "hello" {
			t.Fatal("chat")
		}
	}
	host.Close()
	for _, c := range viewers {
		m := read(c, "member")
		if m.Left != welcome.ID || m.Owner != first {
			t.Fatal("owner transfer")
		}
	}
}

func TestSyncAndChat(t *testing.T) {
	host := &Peer{ID: 1, Compact: true, out: make(chan []byte, 16)}
	other := &Peer{ID: 2, Compact: true, out: make(chan []byte, 16)}
	r := &Room{Members: map[int]*Peer{1: host, 2: other}, Owner: 1}
	url := "sync:1:" + strings.Repeat("a", 64) + ":72000:mp4"
	m := Message{Type: "video", Event: "play", URL: url}
	if r.handle(other, m) || !r.handle(host, m) || !r.State.Paused {
		t.Fatal("sync-only start")
	}
	chat := Message{Type: "chat", Text: "hi"}
	if !r.handle(other, chat) || r.handle(other, chat) || r.handle(host, Message{Type: "chat", Text: strings.Repeat("字", 201)}) {
		t.Fatal("chat limits")
	}
}

func TestOptionalCapacity(t *testing.T) {
	previous := *roomCapacity
	*roomCapacity = 1
	defer func() { *roomCapacity = previous }()
	server := httptest.NewServer(http.HandlerFunc(socket))
	defer server.Close()
	addr := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws?v=2&name=guest&room="
	dial := func(key string) (string, string) {
		t.Helper()
		c, _, err := websocket.DefaultDialer.Dial(addr+key, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		var m struct{ Type, Room string }
		if err := c.ReadJSON(&m); err != nil {
			t.Fatal(err)
		}
		return m.Type, m.Room
	}
	kind, key := dial("")
	if kind != "welcome" {
		t.Fatal(kind)
	}
	if kind, _ := dial(key); kind != "error" {
		t.Fatal("capacity not enforced")
	}
}

func TestSubtitleIsolation(t *testing.T) {
	host := &Peer{ID: 1, Compact: true, out: make(chan []byte, 32)}
	viewer := &Peer{ID: 2, Compact: true, out: make(chan []byte, 32)}
	const url = "https://video.example/v.mp4"
	r := &Room{Owner: 1, Members: map[int]*Peer{1: host, 2: viewer}, State: &State{URL: url, Source: 1}}
	m := Message{Type: "subtitle", URL: url, Event: "put", Title: "中文", Data: "WEBVTT\n\n"}
	if r.handle(viewer, m) || !r.handle(host, m) {
		t.Fatal("only host can publish")
	}
	if len(viewer.out) != 0 {
		t.Fatal("partial content leaked")
	}
	m.Part = 1
	m.Final = true
	m.Data = "00:01.000 --> 00:02.000\nprivate-cue\n"
	if !r.handle(host, m) {
		t.Fatal("completion")
	}
	if frame := string(<-viewer.out); strings.Contains(frame, "private-cue") || !strings.Contains(frame, "中文") {
		t.Fatal("menu must only contain metadata")
	}
	get := Message{Type: "subtitle", Event: "get", URL: url, Track: 1}
	if !r.handle(viewer, get) || len(viewer.out) != 2 || len(host.out) != 1 {
		t.Fatal("on demand download")
	}
	<-viewer.out
	if !strings.Contains(string(<-viewer.out), "private-cue") {
		t.Fatal("missing text")
	}
	r.handle(host, Message{Type: "video", Event: "stop", URL: url})
	if r.handle(viewer, get) {
		t.Fatal("stale download")
	}
}
