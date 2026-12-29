package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// The first four bytes give the JSON length, followed by the index,
// all initialisation segments, then contiguous media for each rendition.
// No padding: the same signed block cache serves adjacent segments.
type rendition struct {
	Kbps  int     `json:"kbps"`
	Init  int64   `json:"init"`
	Sizes []int64 `json:"sizes"`
}
type manifest struct {
	Version   int         `json:"version"`
	Audio     bool        `json:"audio"`
	Durations []float64   `json:"durations"`
	Levels    []rendition `json:"levels"`
}

const segmentSeconds = 4

var ladder = []struct{ height, video int }{{240, 180}, {360, 360}, {480, 640}, {720, 1100}, {1080, 2000}}

func makePack(input, output string) error {
	src, err := filepath.Abs(input)
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(output), ".svpack-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	audio, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", src).Output()
	if err != nil {
		return fmt.Errorf("ffprobe: %w", err)
	}
	index := manifest{Version: 1, Audio: len(audio) > 0}
	var initPaths, mediaPaths []string
	for i, level := range ladder {
		fmt.Fprintf(os.Stderr, "[%d/%d] %d kbps\n", i+1, len(ladder), level.video)
		dir := filepath.Join(tmp, strconv.Itoa(i))
		if err = os.Mkdir(dir, 0700); err != nil {
			return err
		}
		rate := strconv.Itoa(level.video) + "k"
		filter := fmt.Sprintf("fps=24,scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", level.height*16/9, level.height)
		cmd := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-i", src,
			"-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-vf", filter,
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-profile:v", "high", "-level:v", "4.0",
			"-g", "96", "-keyint_min", "96", "-sc_threshold", "0", "-bf", "0",
			"-b:v", rate, "-maxrate", rate, "-bufsize", strconv.Itoa(level.video*2)+"k",
			"-c:a", "aac", "-b:a", "64k", "-ac", "2", "-ar", "48000",
			"-f", "hls", "-hls_segment_type", "fmp4", "-hls_time", strconv.Itoa(segmentSeconds),
			"-hls_list_size", "0", "-hls_flags", "independent_segments", "-hls_segment_filename", "%d.m4s", "video.m3u8")
		cmd.Dir = dir
		cmd.Stderr = os.Stderr
		if err = cmd.Run(); err != nil {
			return fmt.Errorf("ffmpeg: %w", err)
		}
		initPath := filepath.Join(dir, "init.mp4")
		info, err := os.Stat(initPath)
		if err != nil {
			return err
		}
		initPaths = append(initPaths, initPath)
		track := rendition{Kbps: level.video, Init: info.Size()}
		if index.Audio {
			track.Kbps += 64
		}
		durations, err := playlist(filepath.Join(dir, "video.m3u8"))
		if err != nil {
			return err
		}
		if i == 0 {
			index.Durations = durations
		}
		if len(durations) != len(index.Durations) {
			return errors.New("unaligned rendition length")
		}
		for n, d := range durations {
			if d != index.Durations[n] {
				return errors.New("unaligned keyframes")
			}
			path := filepath.Join(dir, strconv.Itoa(n)+".m4s")
			info, err := os.Stat(path)
			if err != nil {
				return err
			}
			mediaPaths = append(mediaPaths, path)
			track.Sizes = append(track.Sizes, info.Size())
		}
		index.Levels = append(index.Levels, track)
	}
	header, err := json.Marshal(index)
	if err != nil || len(header) > 4<<20 {
		return errors.New("invalid or oversized index")
	}
	dst, err := os.OpenFile(output, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	ok := false
	defer func() {
		if !ok {
			dst.Close()
			os.Remove(output)
		}
	}()
	if err = binary.Write(dst, binary.LittleEndian, uint32(len(header))); err != nil {
		return err
	}
	if _, err = dst.Write(header); err != nil {
		return err
	}
	for _, path := range append(initPaths, mediaPaths...) {
		src, err := os.Open(path)
		if err != nil {
			return err
		}
		_, err = io.Copy(dst, src)
		src.Close()
		if err != nil {
			return err
		}
	}
	if err = dst.Close(); err != nil {
		return err
	}
	ok = true
	return nil
}

func playlist(path string) ([]float64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var durations []float64
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		if raw, ok := strings.CutPrefix(lines.Text(), "#EXTINF:"); ok {
			value, _, _ := strings.Cut(raw, ",")
			d, err := strconv.ParseFloat(value, 64)
			if err != nil || d <= 0 {
				return nil, errors.New("invalid segment duration")
			}
			durations = append(durations, d)
		}
	}
	if len(durations) == 0 {
		return nil, errors.New("no video segments")
	}
	return durations, lines.Err()
}
