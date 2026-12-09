import json, re, sys, unicodedata, collections, glob
texts=[]
for f in ["wiki_vi.json","wiki_vi2.json"]:
    try: texts+=json.load(open(f,encoding="utf-8"))
    except Exception: pass
hold=texts[::10]; train=[t for i,t in enumerate(texts) if i%10]
if len(sys.argv)>1 and sys.argv[1]=="all": train=texts
json.dump(hold,open("heldout.json","w",encoding="utf-8"),ensure_ascii=False)
uni=collections.Counter(); bi=collections.Counter()
for t in train:
    for sent in re.split(r"[\n.;!?]+",unicodedata.normalize("NFC",t)):
        toks=[w.lower() for w in re.findall(r"[^\W\d_]+|\d+",sent)]
        prev="^"
        for w in toks:
            if not re.fullmatch(r"[^\W\d_]+",w): prev="^"; continue   # numbers break the chain
            uni[w]+=1; bi[(prev,w)]+=1; prev=w
        # sentence end not modelled
vocab={w for w,c in uni.items() if c>=2 and len(w)<=7}
bi={k:c for k,c in bi.items() if c>=2 and (k[0]=="^" or k[0] in vocab) and k[1] in vocab}
U=",".join(f"{w}:{uni[w]}" for w in sorted(vocab,key=lambda w:-uni[w]))
B=",".join(f"{a} {b}:{c}" for (a,b),c in sorted(bi.items(),key=lambda kv:-kv[1]))
tot=sum(uni[w] for w in vocab)
print("texts",len(texts),"train",len(train),"vocab",len(vocab),"bigrams",len(bi),"bytes",len(U)+len(B),"tokens",tot)
open("lm_data.json","w",encoding="utf-8").write(json.dumps({"total":tot,"uni":U,"bi":B},ensure_ascii=False))
