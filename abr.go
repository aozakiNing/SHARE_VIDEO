package main

import (
	"sort"
	"strings"
	"time"
)

type vote struct {
	level int
	at    time.Time
}

type adaptation struct {
	decisions map[int]int
	order     []int
	votes     map[int]vote
}

func newAdaptation() *adaptation {
	return &adaptation{decisions: map[int]int{}, votes: map[int]vote{}}
}

// Bind a segment to a single rendition throughout the active buffer window.
// A low percentile avoids overloading the slower paths with the fastest
// viewer's requests. Ignore votes left over from an idle buffer or old seek.
func (a *adaptation) choose(id, segment, level int, now time.Time) int {
	v := a.votes[id]
	v.level, v.at = level, now
	a.votes[id] = v
	if decided, ok := a.decisions[segment]; ok {
		return decided
	}
	levels := make([]int, 0, len(a.votes))
	for _, v := range a.votes {
		if now.Sub(v.at) < 18*time.Second {
			levels = append(levels, v.level)
		}
	}
	sort.Ints(levels)
	choice := levels[len(levels)/10]
	a.decisions[segment] = choice
	a.order = append(a.order, segment)
	if len(a.order) > 32 {
		delete(a.decisions, a.order[0])
		a.order = a.order[1:]
	}
	return choice
}

func (r *Room) ready() bool {
	s := r.State
	if s == nil || !s.Preparing || s.Manual || s.Buffers[s.Source] < 100 {
		return false
	}
	total, ready := 0, 0
	for id, p := range r.Members {
		if !p.Compact || id == s.Source {
			continue
		}
		total++
		if s.Buffers[id] == 100 {
			ready++
		}
	}
	return total > 0 && ready*10 >= total*9
}

// Batch progress so a burst of viewer reports costs one roster update.
// The server owns the countdown even when the host's tab is backgrounded.
func (r *Room) progress() {
	s := r.State
	if s == nil || !s.Preparing {
		return
	}
	if !r.ready() {
		s.Countdown = 0
	}
	if s.progressPending {
		return
	}
	s.progressPending = true
	time.AfterFunc(350*time.Millisecond, func() {
		mu.Lock()
		defer mu.Unlock()
		s.progressPending = false
		if r.State != s || !s.Preparing || len(r.Members) == 0 {
			return
		}
		if r.ready() && s.Countdown == 0 {
			deadline := time.Now().Add(3 * time.Second)
			s.Countdown = deadline.UnixMilli()
			time.AfterFunc(time.Until(deadline), func() {
				mu.Lock()
				defer mu.Unlock()
				if r.State == s && s.Countdown == deadline.UnixMilli() && r.ready() {
					r.handle(r.Members[s.Source], Message{Type: "video", Event: "play", URL: s.URL})
				}
			})
		}
		r.multicast(map[string]any{"type": "buffered", "url": s.URL, "buffers": s.Buffers, "countdown": s.Countdown, "manual": s.Manual, "seek_id": s.SeekID})
	})
}

func (r *Room) adaptive(p *Peer, m Message) bool {
	s := r.State
	if s == nil || s.abr == nil || m.URL != s.URL {
		return false
	}
	if m.Type == "countdown" {
		if p.ID != s.Source || !s.Preparing {
			return false
		}
		s.Manual = !m.Prebuffer
		r.progress()
		return true
	}
	if m.Type == "buffered" {
		if !s.Preparing || m.SeekID != s.SeekID {
			return true
		}
		if m.Percent < 0 || m.Percent > 100 {
			return false
		}
		if s.Buffers[p.ID] != m.Percent {
			s.Buffers[p.ID] = m.Percent
			r.progress()
		}
		return true
	}
	if p.ID == s.Source {
		return false
	}
	if !strings.HasSuffix(s.URL, ":svpack") || m.Segment < 0 || m.Segment > 151200 || m.Level < 0 || m.Level >= len(ladder) {
		return false
	}
	level := s.abr.choose(p.ID, m.Segment, m.Level, time.Now())
	p.send(map[string]any{"type": "quality", "url": s.URL, "segment": m.Segment, "level": level})
	return true
}
