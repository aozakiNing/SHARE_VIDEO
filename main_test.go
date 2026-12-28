package main

import "testing"

func TestPermissions(t *testing.T) {
	a := &Peer{ID: 1, out: make(chan []byte, 32)}
	b := &Peer{ID: 2, out: make(chan []byte, 32)}
	c := &Peer{ID: 3, out: make(chan []byte, 32)}
	r := &Room{Members: map[int]*Peer{1: a, 2: b, 3: c}, Owner: 1}
	url := "p2p:1:0123456789abcdef0123456789abcdef:72000:mp4"
	check := func(p *Peer, event string, target int, ok bool) {
		t.Helper()
		if r.handle(p, Message{Type: "video", Event: event, URL: url, Target: target, Offset: 25}) != ok {
			t.Fatalf("unexpected permission for %d %s", p.ID, event)
		}
	}
	check(b, "play", 0, false)
	check(a, "play", 0, true)
	check(b, "seek", 0, false)
	check(a, "grant", 88, false)
	check(a, "grant", 2, true)
	check(b, "pause", 0, false)
	check(b, "grant", 3, false)
	check(b, "stop", 0, false)
	check(c, "seek", 0, false)
	check(a, "pause", 0, true)
	check(b, "seek", 0, true)
	if !r.State.Paused || r.State.Offset != 25 {
		t.Fatal("paused seek")
	}
	check(a, "grant", 3, true)
	check(b, "seek", 0, false)
	check(c, "seek", 0, true)
	check(a, "grant", 0, true)
	check(c, "seek", 0, false)
	check(a, "seek", 0, true)
	check(a, "stop", 0, true)
	if r.State != nil {
		t.Fatal("stop")
	}
}
func TestSignalScope(t *testing.T) {
	a := &Peer{ID: 1, out: make(chan []byte, 4)}
	b := &Peer{ID: 2, out: make(chan []byte, 4)}
	r := &Room{Members: map[int]*Peer{1: a, 2: b}, Owner: 1, State: &State{URL: "active", Source: 1}}
	m := Message{Type: "watch-signal", Kind: "hello", Target: 2, URL: "stale"}
	if r.handle(a, m) {
		t.Fatal("stale accepted")
	}
	m.URL = "active"
	if !r.handle(a, m) || len(b.out) != 1 || len(a.out) != 0 {
		t.Fatal("relay")
	}
	m.Target = 3
	if r.handle(a, m) {
		t.Fatal("foreign target")
	}
}
