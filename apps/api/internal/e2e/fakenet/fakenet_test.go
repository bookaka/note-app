package fakenet

import (
	"sync"
	"testing"
	"time"
)

func collect(t *testing.T, seed int64, f Faults, n int) ([]int, Stats) {
	t.Helper()
	var mu sync.Mutex
	var got []int
	p := NewPipe(seed, func(b []byte) {
		mu.Lock()
		got = append(got, int(b[0]))
		mu.Unlock()
	})
	defer p.Close()
	p.SetFaults(f)
	for i := 0; i < n; i++ {
		p.Send([]byte{byte(i)})
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		s := p.Stats()
		mu.Lock()
		done := s.Sent == n && len(got) == n-s.Dropped
		mu.Unlock()
		if done {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	return append([]int(nil), got...), p.Stats()
}

func TestAPerfectPipeDeliversEverythingInOrder(t *testing.T) {
	got, s := collect(t, 1, Faults{}, 100)
	if len(got) != 100 || s.Dropped+s.Reordered+s.Delayed != 0 {
		t.Fatalf("got %d frames, stats %+v", len(got), s)
	}
	for i, v := range got {
		if v != i {
			t.Fatalf("out of order at %d", i)
		}
	}
}

func TestFaultsDropReorderAndAreRepeatable(t *testing.T) {
	f := Faults{Drop: 0.2, Reorder: 0.2, MaxDelay: time.Millisecond}
	a, sa := collect(t, 7, f, 200)
	b, sb := collect(t, 7, f, 200)
	if sa.Dropped == 0 || sa.Reordered == 0 {
		t.Fatalf("no faults happened: %+v", sa)
	}
	if len(a) != 200-sa.Dropped {
		t.Fatalf("delivered %d, sent 200, dropped %d", len(a), sa.Dropped)
	}
	if sa != sb || len(a) != len(b) {
		t.Fatalf("the same seed behaved differently: %+v vs %+v", sa, sb)
	}
	for i := range a {
		if a[i] != b[i] {
			t.Fatalf("the same seed delivered a different order at %d", i)
		}
	}
	inOrder := true
	for i := 1; i < len(a); i++ {
		if a[i] < a[i-1] {
			inOrder = false
		}
	}
	if inOrder {
		t.Fatal("nothing was reordered")
	}
	seen := map[int]bool{}
	for _, v := range a {
		if seen[v] {
			t.Fatalf("frame %d delivered twice", v)
		}
		seen[v] = true
	}
}
