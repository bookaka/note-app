# Options: P1 Foundation and editor spike
Source: 01-requirements.md v1, project-plan/04-design.md v4. Greenfield, so no code to reuse. Claims about libraries are from general knowledge and are marked "[to verify in the spike]"; nothing was checked online here.

The question: which editor approach do we try, since the spike's whole point is to prove or reject it (FR2 to FR4)? The repo, CI and dev sync server (FR1, FR3) are the same in every option.

## Option A: web-view editor on ProseMirror (e.g. TipTap) with the Yjs ProseMirror binding
The editor runs inside a web view in the Expo app and talks to the app through messages. The Yjs document lives in the web view or in the app and is kept in step through the binding.
- Satisfies: FR2 (rich text and images are standard for this editor family), FR3 (the Yjs binding is a well-used one [to verify]), FR4 (dictated text is inserted by a message into the web view). Partly: FR2.AC3 (100,000 characters) and FR2.AC4 (Vietnamese composing input in a web view on Android) are the real unknowns.
- Pros: most mature rich-text plus Yjs combination; large community; images, lists and checkboxes available as extensions [to verify].
- Cons: web view brings bridge latency, keyboard and scroll quirks, and composing-input bugs; bundle size.
- Main risk: Vietnamese composing input or the keyboard misbehaving inside the web view on Android.
- Effort: M.

## Option B: web-view editor on another engine with its own Yjs support (e.g. Lexical)
Same shape as A with a different editor engine that has a collaboration module built on Yjs [to verify].
- Satisfies: the same requirements as A, with the same unknowns.
- Pros: a second, independent candidate if A fails on input handling; the engine is designed with mobile-friendly input in mind [to verify].
- Cons: less proven than A with Yjs; fewer ready-made extensions for images and checkboxes [to verify].
- Main risk: the Yjs collaboration module is less complete or changes more often.
- Effort: M.

## Option C: native React Native rich-text component with a hand-written Yjs binding
No web view. A native editor component is bound to a Yjs document by code we write.
- Satisfies: FR2 and FR4 if a suitable component exists; FR3 depends entirely on our own binding.
- Pros: native input and keyboard behavior; no bridge.
- Cons: no mature ready-made binding is known to me [to verify]; writing and testing a correct binding is a project in itself, in the riskiest area (BR7).
- Main risk: the binding loses or duplicates text under concurrent edits.
- Effort: L, and unlikely to fit the timebox.

## Recommendation
**Option A first, with Option B as the named second candidate inside the same timebox.** A has the most mature rich-text plus Yjs support, and the spike should test it on the unknowns that matter (Vietnamese composing input, 100,000 characters, dictation insertion) on day one, before building anything else. If A fails those on the real phone, switch to B for the rest of the timebox; if both fail, the go/no-go is "no-go" and the run stops and asks you (PB3). Option C is rejected for this phase: it moves the risk from "does the editor work" to "can we write a CRDT binding", which is the wrong thing to learn in a spike. Weakness of the recommendation: it assumes the web-view approach is acceptable for the product; a no-go on both A and B means the product needs a different answer, and we learn that early and cheaply.

## Decision
- Chosen: **Option A first, Option B as the named second candidate** within the same timebox, by the user.
- Reason: A has the most mature rich-text plus Yjs support; the unknowns (Vietnamese composing input, 100,000 characters, dictation insertion) are tested on the real phone first; B is a cheap second chance.
- Rejected: Option C (moves the risk to writing our own CRDT binding, the wrong thing to learn in a spike). "A only" was not chosen because a second engine costs little to try.
- Carry into plan and design: day-one tests of the three unknowns on the phone; a clear switch point from A to B; if both fail, no-go and stop and ask (PB3).
