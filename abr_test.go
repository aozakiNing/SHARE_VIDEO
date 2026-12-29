package main

import (
	"encoding/json"
	"testing"
	"time"
)

func TestSharedRendition(t *testing.T) {
	a := newAdaptation()
	now := time.Now()
	if a.choose(1, 0, 1, now) != 1 || a.choose(2, 0, 0, now) != 1 {
		t.Fatal("different quality for the same segment")
	}
	if a.choose(1, 1, 3, now) != 0 {
		t.Fatal("slow path ignored")
	}
	if a.choose(1, 2, 3, now.Add(20*time.Second)) != 3 {
		t.Fatal("expired path held back quality")
	}
	for i := 3; i < 200; i++ {
		a.choose(1, i, 1, now)
	}
	if len(a.decisions) != 32 {
		t.Fatal("unbounded segment history")
	}
}

func TestPreparationThreshold(t *testing.T) {
	s := &State{Preparing: true, Source: 1, Buffers: map[int]int{}}
	r := &Room{State: s, Members: map[int]*Peer{}}
	for id := 1; id <= 101; id++ {
		r.Members[id] = &Peer{ID: id, Compact: true}
		if id <= 90 {
			s.Buffers[id] = 100
		}
	}
	if r.ready() {
		t.Fatal("89 percent must not start")
	}
	s.Buffers[91] = 100
	if !r.ready() {
		t.Fatal("90 percent must start")
	}
	s.Buffers[1] = 95
	if r.ready() {
		t.Fatal("host still loading")
	}
}

func TestServerCountdown(t *testing.T) {
	host := &Peer{ID: 1, Compact: true, out: make(chan []byte, 20)}
	guest := &Peer{ID: 2, Compact: true, out: make(chan []byte, 20)}
	r := &Room{Owner: 1, Members: map[int]*Peer{1: host, 2: guest}}
	const url = "https://example.org/test.mp4"
	send := func(p *Peer, m Message) bool {
		m.URL = url
		mu.Lock()
		defer mu.Unlock()
		return r.handle(p, m)
	}
	if !send(host, Message{Type: "video", Event: "play", Prebuffer: true}) ||
		send(guest, Message{Type: "countdown"}) ||
		send(guest, Message{Type: "buffered", Percent: 110}) {
		t.Fatal("permissions")
	}
	for _, p := range []*Peer{host, guest} {
		send(p, Message{Type: "buffered", Percent: 100})
	}
	wait := func(kind string, active bool) {
		t.Helper()
		select {
		case frame := <-host.out:
			var data struct {
				Type      string
				Countdown int64
				State     *State `json:"now_playing"`
			}
			if json.Unmarshal(frame, &data) != nil || data.Type != kind {
				t.Fatalf("bad frame %s", frame)
			}
			if kind == "buffered" && (data.Countdown != 0) != active {
				t.Fatal("countdown mismatch")
			}
			if kind == "playback" && (data.State.Paused == active || data.State.Preparing == active) {
				t.Fatal("playback state")
			}
		case <-time.After(5 * time.Second):
			t.Fatal("missing " + kind)
		}
	}
	wait("playback", false)
	wait("buffered", true)
	send(host, Message{Type: "countdown"})
	wait("buffered", false)
	send(host, Message{Type: "countdown", Prebuffer: true})
	wait("buffered", true)
	wait("playback", true)
}
