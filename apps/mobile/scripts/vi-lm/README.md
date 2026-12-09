# Vietnamese syllable model (`src/vi-lm-data.ts`)

`src/vi-tone.ts` picks the tone and marks of a syllable by its neighbours. It needs counts of
syllables and syllable pairs. Only the counts are kept in the repo (no text): the source is public
Vietnamese Wikipedia text (CC BY-SA), read through its API and thrown away after counting.

To rebuild (Python 3, standard library only):

1. `python fetch_wiki.py` and `python fetch_wiki_long.py` write `wiki_vi.json` and `wiki_vi2.json`
   (random intros and the first 1,200 characters of long articles).
2. `python build_lm.py` counts them into `lm_data.json` (every tenth text is held out in
   `heldout.json` for measuring; `python build_lm.py all` counts everything).
3. `python emit_ts.py ../../src/vi-lm-data.ts` writes the module.

Measured with the held-out text, a swap must be `exp(9)` times likelier to be taken (`TUNING.cost`):
0.07% of correct syllables changed and 71% of tone or mark errors put in on purpose were repaired.
Lower costs repair more but also damage correct everyday text (cost 5: 0.7% of syllables, 11% of the
test notes' lines), because the source text is encyclopaedic, not notes. A larger, more casual corpus
would let the cost come down.
