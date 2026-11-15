package live

import "time"

// Config holds the gateway's limits. Zero values take the defaults of the protocol.
type Config struct {
	AuthTimeout      time.Duration // the auth frame must arrive within this (5 s)
	MaxFrameBytes    int           // largest client frame (6 MiB)
	FramesPerSecond  int           // per socket, as a token bucket with the same burst (50)
	MaxSockets       int           // in total, authenticated or not (100)
	MaxUnauthPerAddr int           // sockets not yet authenticated per client address (3)
	SendQueueFrames  int           // frames waiting to be written to one socket (256)
	SendQueueBytes   int           // bytes waiting to be written to one socket (8 MiB)
	SessionCache     time.Duration // how long a session check is trusted (1 s)
	WriteTimeout     time.Duration // one frame write to a socket (10 s)
	MinAppVersion    string        // empty = no minimum
	OriginPatterns   []string      // browser origins allowed to connect (hosts, as for CORS)
	Now              func() time.Time
}

func (c Config) withDefaults() Config {
	if c.AuthTimeout == 0 {
		c.AuthTimeout = 5 * time.Second
	}
	if c.MaxFrameBytes == 0 {
		c.MaxFrameBytes = 6 << 20
	}
	if c.FramesPerSecond == 0 {
		c.FramesPerSecond = 50
	}
	if c.MaxSockets == 0 {
		c.MaxSockets = 100
	}
	if c.MaxUnauthPerAddr == 0 {
		c.MaxUnauthPerAddr = 3
	}
	if c.SendQueueFrames == 0 {
		c.SendQueueFrames = 256
	}
	if c.SendQueueBytes == 0 {
		c.SendQueueBytes = 8 << 20
	}
	if c.SessionCache == 0 {
		c.SessionCache = time.Second
	}
	if c.WriteTimeout == 0 {
		c.WriteTimeout = 10 * time.Second
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	return c
}

// bucket is a token bucket: rate tokens per second, holding at most rate tokens. Used by one
// goroutine (the socket's reader), so it needs no lock.
type bucket struct {
	rate   float64
	tokens float64
	last   time.Time
}

func newBucket(rate int, now time.Time) *bucket {
	return &bucket{rate: float64(rate), tokens: float64(rate), last: now}
}

// take spends one token and reports whether one was available.
func (b *bucket) take(now time.Time) bool {
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		b.tokens += elapsed * b.rate
		if b.tokens > b.rate {
			b.tokens = b.rate
		}
		b.last = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
