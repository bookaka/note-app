// Package fakenet is a lossy, slow, reordering link for tests. A Pipe carries frames in one
// direction and, according to its Faults, drops some, delays some and swaps some with the next one.
// Decisions come from a seeded random source, so a test run can be repeated exactly (the delays are
// short real sleeps; no test asserts on timing).
package fakenet

import (
	"math/rand"
	"sync"
	"time"
)

// Faults describe how a pipe misbehaves. The zero value is a perfect link.
type Faults struct {
	Drop     float64       // chance that a frame is lost
	Reorder  float64       // chance that a frame is held back and delivered after the next one
	MaxDelay time.Duration // each frame waits a random time up to this
}

// Pipe delivers frames in one direction, one at a time and in a single goroutine, so the receiver
// sees them in the (possibly reordered) order the pipe decided.
type Pipe struct {
	deliver func([]byte)
	in      chan []byte
	done    chan struct{}

	mu     sync.Mutex
	rng    *rand.Rand
	faults Faults
	held   []byte // a frame waiting to be delivered after the next one
	stats  Stats
}

// Stats count what a pipe did.
type Stats struct {
	Sent, Dropped, Delayed, Reordered int
}

// NewPipe starts a pipe that calls deliver for every frame that gets through.
func NewPipe(seed int64, deliver func([]byte)) *Pipe {
	p := &Pipe{deliver: deliver, in: make(chan []byte, 4096), done: make(chan struct{}), rng: rand.New(rand.NewSource(seed))}
	go p.run()
	return p
}

// SetFaults changes how the pipe behaves from the next frame on.
func (p *Pipe) SetFaults(f Faults) {
	p.mu.Lock()
	p.faults = f
	p.mu.Unlock()
}

// Send hands a frame to the pipe. It never blocks for long: the pipe has a large buffer.
func (p *Pipe) Send(frame []byte) {
	select {
	case p.in <- frame:
	case <-p.done:
	}
}

// Close stops the pipe; frames still in it are lost (like a cut connection).
func (p *Pipe) Close() {
	select {
	case <-p.done:
	default:
		close(p.done)
	}
}

// Stats returns the counters so far.
func (p *Pipe) Stats() Stats {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.stats
}

func (p *Pipe) run() {
	for {
		var frame []byte
		select {
		case <-p.done:
			return
		case frame = <-p.in:
		case <-time.After(20 * time.Millisecond):
			// Nothing new: a held-back frame must not wait forever.
			if held := p.takeHeld(); held != nil {
				p.deliver(held)
			}
			continue
		}
		p.mu.Lock()
		p.stats.Sent++
		f := p.faults
		drop := p.rng.Float64() < f.Drop
		reorder := !drop && p.held == nil && p.rng.Float64() < f.Reorder
		var delay time.Duration
		if !drop && f.MaxDelay > 0 {
			delay = time.Duration(p.rng.Int63n(int64(f.MaxDelay)))
		}
		switch {
		case drop:
			p.stats.Dropped++
		case reorder:
			p.stats.Reordered++
			p.held = frame
		}
		if delay > 0 {
			p.stats.Delayed++
		}
		p.mu.Unlock()
		if drop || reorder {
			continue
		}
		if delay > 0 {
			select {
			case <-time.After(delay):
			case <-p.done:
				return
			}
		}
		p.deliver(frame)
		if held := p.takeHeld(); held != nil {
			p.deliver(held) // the held frame arrives after the one that overtook it
		}
	}
}

func (p *Pipe) takeHeld() []byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	h := p.held
	p.held = nil
	return h
}
