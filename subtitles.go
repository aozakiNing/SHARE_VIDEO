package main

import (
	"strings"
	"time"
)

// Chunks stay in memory for one screening. Only the menu is broadcast.
// Send the actual subtitles to a viewer on first selection.
type Subtitle struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	chunks []string
	size   int
}

const maxSubtitleBytes = 512 * 1024

func (r *Room) subtitle(p *Peer, m Message) bool {
	s := r.State
	if s == nil || s.URL != m.URL {
		return false
	}
	switch m.Event {
	case "get":
		if m.Track < 1 || m.Track > len(s.Tracks) || time.Since(p.lastFetch[m.Track-1]) < 200*time.Millisecond {
			return false
		}
		track := s.Tracks[m.Track-1]
		if cap(p.out)-len(p.out) < len(track.chunks)+8 {
			return false
		}
		p.lastFetch[m.Track-1] = time.Now()
		for n, data := range track.chunks {
			p.send(map[string]any{"type": "subtitle", "url": m.URL, "track": track.ID, "part": n,
				"data": data, "final": n == len(track.chunks)-1})
		}
		return true
	case "put":
		if p.ID != s.Source || len(s.Tracks) >= 8 || len(m.Data) == 0 || len(m.Data) > 32000 {
			return false
		}
		if m.Part == 0 {
			name := strings.TrimSpace(m.Title)
			if name == "" || len(name) > 256 || !strings.HasPrefix(m.Data, "WEBVTT\n") {
				return false
			}
			s.upload = &Subtitle{Name: name, ID: len(s.Tracks) + 1}
		}
		upload := s.upload
		if upload == nil || m.Part != len(upload.chunks) || m.Part >= 70 || upload.size+len(m.Data) > maxSubtitleBytes {
			s.upload = nil
			return false
		}
		upload.chunks = append(upload.chunks, m.Data)
		upload.size += len(m.Data)
		if m.Final {
			s.Tracks = append(s.Tracks, upload)
			s.upload = nil
			r.multicast(map[string]any{"type": "subtitles", "url": s.URL, "tracks": s.Tracks})
		}
		return true
	}
	return false
}
