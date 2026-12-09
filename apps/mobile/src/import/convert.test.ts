import { describe, expect, it } from "vitest";
import { convertExport, importKind, parseCsv } from "./convert";
import { htmlToMarkdown } from "./html";

const TODAY = "2026-12-09";

describe("htmlToMarkdown", () => {
  it("keeps headings, emphasis, links and nested lists", () => {
    const { markdown } = htmlToMarkdown(
      `<h1>Plan</h1><p>Some <b>bold</b> and <i>soft</i> with <a href="https://a.test/x">a link</a>.</p>
       <ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul><ol><li>a</li><li>b</li></ol>`,
    );
    expect(markdown).toBe(
      "# Plan\n\nSome **bold** and _soft_ with [a link](https://a.test/x).\n\n- one\n  - inner\n- two\n\n1. a\n2. b",
    );
  });

  it("turns Evernote checkboxes into task items and counts media", () => {
    const { markdown, media } = htmlToMarkdown(
      `<en-note><div><en-todo checked="true"/>milk</div><div><en-todo/>eggs</div><div><en-media hash="x" type="image/png"/></div></en-note>`,
    );
    expect(markdown).toBe("- [x] milk\n- [ ] eggs");
    expect(media).toBe(1);
  });

  it("drops scripts and unsafe link targets, and decodes entities", () => {
    const { markdown } = htmlToMarkdown(
      `<script>alert(1)</script><p>a &amp; b &#233;</p><a href="javascript:x()">click</a>`,
    );
    expect(markdown).toBe("a & b é\n\nclick");
  });

  it("writes code blocks and quotes", () => {
    const { markdown } = htmlToMarkdown(
      `<pre>let a = 1;\nlet b = 2;</pre><blockquote><p>said</p></blockquote>`,
    );
    expect(markdown).toBe("```\nlet a = 1;\nlet b = 2;\n```\n\n> said");
  });
});

describe("importKind", () => {
  it("reads Keep json but not the duplicate html, nor the app's own data.json", () => {
    expect(importKind("Takeout/Keep/Idea.json")).toBe("keep");
    expect(importKind("Takeout/Keep/Idea.html")).toBeNull();
    expect(importKind("data.json")).toBeNull();
    expect(importKind("Notes/a.html")).toBe("html");
    expect(importKind("a.enex")).toBe("enex");
    expect(importKind("Inbox.csv")).toBe("csv");
    expect(importKind("__MACOSX/._a.html")).toBeNull();
  });
});

describe("Google Keep", () => {
  it("makes a note with its checklist and labels, and skips the trash", () => {
    const c = convertExport(
      "Takeout/Keep/Shopping.json",
      JSON.stringify({
        title: "Shopping",
        textContent: "for the week",
        listContent: [
          { text: "milk", isChecked: true },
          { text: "eggs", isChecked: false },
          { text: " ", isChecked: false },
        ],
        labels: [{ name: "home" }],
        attachments: [{ filePath: "a.jpg" }],
      }),
      TODAY,
    )!;
    expect(c.notes).toEqual([
      {
        path: ["Google Keep"],
        title: "Shopping",
        markdown: "for the week\n\n- [x] milk\n- [ ] eggs",
        tags: ["home"],
      },
    ]);
    expect(c.skipped).toBe(1);
    expect(
      convertExport("Keep/x.json", JSON.stringify({ textContent: "gone", isTrashed: true }), TODAY)!
        .notes,
    ).toEqual([]);
  });

  it("uses the first line when the note has no title, and survives bad json", () => {
    const c = convertExport(
      "Keep/y.json",
      JSON.stringify({ title: "", textContent: "call mum\nlater" }),
      TODAY,
    )!;
    expect(c.notes[0]!.title).toBe("call mum");
    expect(convertExport("Keep/z.json", "{nope", TODAY)!.skipped).toBe(1);
    expect(convertExport("Keep/w.json", JSON.stringify({ hello: 1 }), TODAY)!.skipped).toBe(1);
  });
});

describe("Evernote", () => {
  const enex = `<?xml version="1.0"?><en-export><note><title>Soup &amp; bread</title>
    <content><![CDATA[<?xml version="1.0"?><en-note><div>Boil <b>water</b></div><div><en-todo/>salt</div></en-note>]]></content>
    <tag>food</tag><tag>home</tag>
    <resource><data encoding="base64">AAAA</data><mime>image/png</mime></resource></note>
    <note><title></title><content><![CDATA[<en-note><div>no title here</div></en-note>]]></content></note></en-export>`;
  it("reads every note with tags and counts the attachment", () => {
    const c = convertExport("Notebooks/Recipes.enex", enex, TODAY)!;
    expect(c.notes).toHaveLength(2);
    expect(c.notes[0]).toEqual({
      path: ["Recipes"],
      title: "Soup & bread",
      markdown: "Boil **water**\n- [ ] salt",
      tags: ["food", "home"],
    });
    expect(c.notes[1]!.title).toBe("no title here");
    expect(c.skipped).toBe(1);
  });
});

describe("Apple Notes (html)", () => {
  it("uses the page title, or the file name, and keeps the folder", () => {
    const a = convertExport(
      "Notes/Trips/Hanoi.html",
      "<html><head><title>Hanoi trip</title></head><body><div>Pack light</div></body></html>",
      TODAY,
    )!;
    expect(a.notes[0]).toMatchObject({
      path: ["Notes", "Trips"],
      title: "Hanoi trip",
      markdown: "Pack light",
    });
    const b = convertExport("Hue.html", "<div>Beach</div>", TODAY)!;
    expect(b.notes[0]!.title).toBe("Hue");
  });
});

describe("Todoist", () => {
  const csv = [
    "TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE",
    'task,"Buy, then pay",,1,1,me,,2026-12-10T09:30,en,',
    "task,Pick a card,,4,2,me,,,en,",
    "section,Later,,,,,,,,",
    'task,Water plants,"every other room, ok",4,1,me,,every day,en,',
    "note,ignore me,,,,,,,,",
  ].join("\n");
  it("makes tasks with dates, steps, priority and sections", () => {
    const c = convertExport("Home.csv", csv, TODAY)!;
    expect(c.tasks).toEqual([
      {
        title: "Buy, then pay",
        day: "2026-12-10",
        startMin: 570,
        repeat: "none",
        list: "Home",
        priority: true,
        parent: null,
      },
      {
        title: "Pick a card",
        day: null,
        startMin: null,
        repeat: "none",
        list: "Home",
        priority: false,
        parent: 0,
      },
      {
        title: "Water plants",
        day: expect.any(String),
        startMin: null,
        repeat: "daily",
        list: "Home · Later",
        priority: false,
        parent: null,
      },
    ]);
    expect(c.notes[0]).toMatchObject({
      title: "Todoist · Home",
      markdown: "- **Water plants**: every other room, ok",
    });
  });
  it("ignores a csv that is not a Todoist export", () => {
    expect(convertExport("other.csv", "a,b\n1,2", TODAY)!.skipped).toBe(1);
  });
});

describe("parseCsv", () => {
  it("handles quotes, doubled quotes and line breaks in fields", () => {
    expect(parseCsv('a,"b ""q"" c","x\ny"\r\n1,2,3\n')).toEqual([
      ["a", 'b "q" c', "x\ny"],
      ["1", "2", "3"],
    ]);
  });
});
