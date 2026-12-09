import json, urllib.request, urllib.parse, time, random
H={"User-Agent":"corpus-stats-script/1.0"}
def api(**p):
    p["format"]="json"
    return json.load(urllib.request.urlopen(urllib.request.Request("https://vi.wikipedia.org/w/api.php?"+urllib.parse.urlencode(p),headers=H),timeout=30))
r=api(action="query",list="querypage",qppage="Longpages",qplimit=500)
titles=[x["title"] for x in r["query"]["querypage"]["results"]]
random.seed(3); random.shuffle(titles); titles=titles[:420]
out=[]
for t in titles:
    try:
        r=api(action="query",prop="extracts",explaintext=1,exchars=1200,titles=t,exlimit=1)
        for p in r["query"]["pages"].values():
            x=p.get("extract","")
            if x: out.append(x)
    except Exception: time.sleep(1)
    time.sleep(0.15)
json.dump(out,open("wiki_vi2.json","w",encoding="utf-8"),ensure_ascii=False); print(len(out),sum(map(len,out)))
