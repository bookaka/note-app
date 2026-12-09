import json, urllib.request, urllib.parse, time
out=[]; seen=set()
for i in range(160):
    q=urllib.parse.urlencode({"action":"query","format":"json","generator":"random","grnnamespace":0,"grnlimit":20,"prop":"extracts","exintro":1,"explaintext":1,"exlimit":20})
    try:
        r=json.load(urllib.request.urlopen(urllib.request.Request("https://vi.wikipedia.org/w/api.php?"+q,headers={"User-Agent":"corpus-stats-script/1.0"}),timeout=30))
    except Exception as e:
        time.sleep(2); continue
    for p in r.get("query",{}).get("pages",{}).values():
        if p["pageid"] in seen: continue
        seen.add(p["pageid"]); t=p.get("extract","").strip()
        if t: out.append(t)
    time.sleep(0.3)
json.dump(out,open("wiki_vi.json","w",encoding="utf-8"),ensure_ascii=False)
print(len(out),sum(map(len,out)))
