package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"strings"
)

// One sequence space for the audit feed (INV-2952).
//
// A reader keeps one number, the last seq it saw, and asks for what comes after it. That works
// only if every answer numbers events the same way. The daemon used to start at 0 on every start,
// so after a restart an open audit view asked for events after 48211 in a space that had only
// reached 12, and saw nothing. Now the daemon continues from the highest seq in its file, and an
// epoch names the space: it stays the same while the file carries the history, and is new when a
// daemon starts on no history (a rebuilt box, a deleted file), so a reader knows to start over
// rather than wait for the new numbers to pass its old one.

// EpochPath is where the epoch is kept, beside the events file, so the file reader in boxd answers
// in the same space as the daemon when the daemon does not answer.
func EpochPath(persistPath string) string {
	return persistPath + ".epoch"
}

// highestSeq reads the highest seq in the events file, 0 when there is none. The highest and not
// the last: a file written before the sequence was kept holds one run per daemon start.
func highestSeq(persistPath string) int64 {
	f, err := os.Open(persistPath)
	if err != nil {
		return 0
	}
	defer f.Close()
	var highest int64
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		var line struct {
			Seq int64 `json:"seq"`
		}
		if json.Unmarshal(scanner.Bytes(), &line) == nil && line.Seq > highest {
			highest = line.Seq
		}
	}
	return highest
}

func newEpoch() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "unknown"
	}
	return hex.EncodeToString(buf)
}

// loadSequence returns where numbering continues and the epoch it continues in. With no history the
// space is new: a new epoch, written for the file reader. With history, the kept epoch, or a new one
// written when the file predates it.
func loadSequence(persistPath string) (int64, string) {
	if persistPath == "" {
		return 0, newEpoch()
	}
	seq := highestSeq(persistPath)
	if seq > 0 {
		if kept, err := os.ReadFile(EpochPath(persistPath)); err == nil {
			if epoch := strings.TrimSpace(string(kept)); epoch != "" {
				return seq, epoch
			}
		}
	}
	epoch := newEpoch()
	_ = os.WriteFile(EpochPath(persistPath), []byte(epoch+"\n"), 0644)
	return seq, epoch
}
