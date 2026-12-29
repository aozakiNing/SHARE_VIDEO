package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// Optional offline preparation. Never invoked by a network request.
func prepare(input, output string, kbps int) error {
	if strings.EqualFold(filepath.Ext(output), ".svpack") {
		return makePack(input, output)
	}
	if kbps < 128 || kbps > 4000 || !strings.EqualFold(filepath.Ext(output), ".mp4") {
		return fmt.Errorf("use -output video.mp4 and -video-kbps between 128 and 4000")
	}
	src, err := filepath.Abs(input)
	if err != nil {
		return err
	}
	dst, err := filepath.Abs(output)
	if err != nil {
		return err
	}
	rate := strconv.Itoa(kbps) + "k"
	cmd := exec.Command("ffmpeg", "-nostdin", "-n", "-hide_banner", "-loglevel", "error",
		"-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
		"-vf", "scale=w='min(640,iw)':h='min(360,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-g", "48", "-b:v", rate,
		"-maxrate", rate, "-bufsize", strconv.Itoa(kbps*2)+"k", "-c:a", "aac", "-ac", "2", "-b:a", "64k",
		"-movflags", "+faststart", dst)
	cmd.Stderr = os.Stderr
	return cmd.Run()
}
