import json,sys
d=json.load(open("lm_data.json",encoding="utf-8"))
out=f'''/** Generated: syllable and syllable-pair counts of public Vietnamese text (see vi-tone.ts). Do not edit. */
export const LM = {{
  total: {d["total"]},
  uni: {json.dumps(d["uni"],ensure_ascii=False)},
  bi: {json.dumps(d["bi"],ensure_ascii=False)},
}};
'''
open(sys.argv[1],"w",encoding="utf-8").write(out)
print(len(out))
