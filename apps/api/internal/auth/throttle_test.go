package auth

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeClock struct{ now time.Time }

func (c *fakeClock) Now() time.Time          { return c.now }
func (c *fakeClock) Advance(d time.Duration) { c.now = c.now.Add(d) }

func newTestThrottle() (*Throttle, *fakeClock) {
	clock := &fakeClock{now: time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)}
	return NewThrottle(clock.Now), clock
}

func TestFiveFailuresLockThePairForFifteenMinutes(t *testing.T) {
	th, clock := newTestThrottle()
	for i := 0; i < 4; i++ {
		th.Fail("Owner@Example.test", "198.51.100.1")
		if wait := th.Check("owner@example.test", "198.51.100.1"); wait != 0 {
			t.Fatalf("locked after only %d failures", i+1)
		}
	}
	th.Fail("owner@example.test", "198.51.100.1")
	wait := th.Check(" OWNER@example.test ", "198.51.100.1")
	if wait <= 0 || wait > 15*time.Minute {
		t.Fatalf("expected a lock of up to 15 minutes, got %v (identifiers are normalised)", wait)
	}
	clock.Advance(14 * time.Minute)
	if th.Check("owner@example.test", "198.51.100.1") == 0 {
		t.Error("still locked at 14 minutes")
	}
	clock.Advance(2 * time.Minute)
	if th.Check("owner@example.test", "198.51.100.1") != 0 {
		t.Error("the lock must end after 15 minutes")
	}
}

func TestAnAttackerLocksOnlyTheirOwnPair(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 5; i++ {
		th.Fail("owner@example.test", "203.0.113.66") // the attacker's address
	}
	if th.Check("owner@example.test", "203.0.113.66") == 0 {
		t.Fatal("the attacker's pair should be locked")
	}
	if th.Check("owner@example.test", "198.51.100.1") != 0 {
		t.Error("the owner, from another address, must not be locked out")
	}
}

func TestTwentyFailuresFromOneAddressLockTheAddress(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 20; i++ {
		th.Fail(fmt.Sprintf("user%d@example.test", i), "203.0.113.66") // many identifiers, one address
	}
	if th.Check("someone-else@example.test", "203.0.113.66") == 0 {
		t.Error("the address should be locked for every identifier")
	}
	if th.Check("someone-else@example.test", "198.51.100.1") != 0 {
		t.Error("other addresses are unaffected")
	}
}

func TestLockLooksTheSameForKnownAndUnknownIdentifiers(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 5; i++ {
		th.Fail("does-not-exist@example.test", "198.51.100.1")
		th.Fail("owner@example.test", "198.51.100.2")
	}
	a := th.Check("does-not-exist@example.test", "198.51.100.1")
	b := th.Check("owner@example.test", "198.51.100.2")
	if a == 0 || b == 0 {
		t.Fatalf("both should be locked (%v, %v)", a, b)
	}
	if d := a - b; d > time.Second || d < -time.Second {
		t.Errorf("lock lengths differ: %v vs %v", a, b)
	}
}

func TestSuccessClearsThePairAndOldFailuresExpire(t *testing.T) {
	th, clock := newTestThrottle()
	for i := 0; i < 4; i++ {
		th.Fail("owner@example.test", "198.51.100.1")
	}
	th.Success("owner@example.test", "198.51.100.1")
	th.Fail("owner@example.test", "198.51.100.1")
	if th.Check("owner@example.test", "198.51.100.1") != 0 {
		t.Error("a successful sign-in must clear the pair's failures")
	}
	for i := 0; i < 3; i++ {
		th.Fail("owner@example.test", "198.51.100.1")
	}
	clock.Advance(16 * time.Minute) // the window passes
	th.Fail("owner@example.test", "198.51.100.1")
	if th.Check("owner@example.test", "198.51.100.1") != 0 {
		t.Error("failures older than 15 minutes must not count")
	}
}

func TestThrottleMemoryIsBounded(t *testing.T) {
	th, clock := newTestThrottle()
	for i := 0; i < 50_000; i++ {
		th.Fail(fmt.Sprintf("u%d@example.test", i), fmt.Sprintf("10.0.%d.%d", i/250%250, i%250))
	}
	if n := th.size(); n > maxThrottleEntries+100 {
		t.Errorf("entries = %d, the table must stay bounded", n)
	}
	clock.Advance(time.Hour)
	th.Fail("x@example.test", "10.9.9.9")
	if n := th.size(); n > 10 {
		t.Errorf("expired entries must be pruned, %d remain", n)
	}
}

func TestLockedEntriesSurviveEviction(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 5; i++ {
		th.Fail("owner@example.test", "203.0.113.66")
	}
	if th.Check("owner@example.test", "203.0.113.66") == 0 {
		t.Fatal("setup: the pair should be locked")
	}
	// Flood the table from many addresses so eviction has to run.
	for i := 0; i < 30_000; i++ {
		th.Fail(fmt.Sprintf("flood%d@example.test", i), fmt.Sprintf("10.%d.%d.%d", i/65025%250, i/255%255, i%255))
	}
	if th.Check("owner@example.test", "203.0.113.66") == 0 {
		t.Error("a flood must not free a locked pair")
	}
}

func TestThrottleKeysAreBounded(t *testing.T) {
	th, _ := newTestThrottle()
	long := strings.Repeat("a", 1<<20)
	th.Fail(long, "198.51.100.1")
	for key := range th.m {
		if len(key) > 400 {
			t.Errorf("a throttle key of %d bytes: the table must not store whole identifiers", len(key))
		}
	}
	// Two long identifiers with the same prefix must stay distinct.
	th2, _ := newTestThrottle()
	for i := 0; i < 5; i++ {
		th2.Fail(long+"x", "198.51.100.1")
	}
	if th2.Check(long+"y", "198.51.100.1") != 0 {
		t.Error("different identifiers must not share a key")
	}
	if th2.Check(long+"x", "198.51.100.1") == 0 {
		t.Error("the same identifier must be locked")
	}
}

func TestReserveIsAtomicUnderParallelAttempts(t *testing.T) {
	th, _ := newTestThrottle()
	const attempts = 200
	var allowed int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if th.Reserve("owner@example.test", "198.51.100.1") == 0 {
				atomic.AddInt32(&allowed, 1)
			}
		}()
	}
	close(start)
	wg.Wait()
	if allowed != pairFailureLimit {
		t.Errorf("%d of %d parallel attempts were allowed, want exactly %d: the check and the count must be one step", allowed, attempts, pairFailureLimit)
	}
}

func TestReleaseGivesAReservationBackAndSuccessClears(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 4; i++ {
		if th.Reserve("owner@example.test", "198.51.100.1") != 0 {
			t.Fatal("unexpected lock")
		}
	}
	th.Release("owner@example.test", "198.51.100.1") // e.g. a malformed body: not a password guess
	for i := 0; i < 2; i++ {
		if th.Reserve("owner@example.test", "198.51.100.1") != 0 {
			t.Errorf("after a release, reservation %d of the last two is still allowed", i+1)
		}
	}
	if th.Reserve("owner@example.test", "198.51.100.1") == 0 {
		t.Error("the pair should now be locked: five guesses were counted")
	}
	// A successful sign-in clears the pair and refunds its own reservation.
	th2, _ := newTestThrottle()
	for i := 0; i < 4; i++ {
		th2.Reserve("owner@example.test", "198.51.100.1")
	}
	th2.Reserve("owner@example.test", "198.51.100.1")
	th2.Success("owner@example.test", "198.51.100.1")
	if th2.Reserve("owner@example.test", "198.51.100.1") != 0 {
		t.Error("a success must clear the pair")
	}
}

func TestIPv6AddressesAreGroupedByTheirSlash64(t *testing.T) {
	th, _ := newTestThrottle()
	for i := 0; i < 5; i++ {
		th.Reserve("owner@example.test", fmt.Sprintf("2001:db8:1:2::%x", i+1)) // 5 hosts of one /64
	}
	if th.Check("owner@example.test", "2001:db8:1:2:aaaa:bbbb:cccc:dddd") == 0 {
		t.Error("another host of the same /64 must share the lock")
	}
	if th.Check("owner@example.test", "2001:db8:1:3::1") != 0 {
		t.Error("a different /64 is a different address")
	}
	if th.Check("owner@example.test", "192.0.2.1") != 0 {
		t.Error("IPv4 is unaffected")
	}
	if got := normalizeAddress(strings.Repeat("x", 500)); len(got) > 64 {
		t.Errorf("an unparseable address must stay bounded, got %d bytes", len(got))
	}
}
