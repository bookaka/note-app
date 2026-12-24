#!/usr/bin/env node
// A stand-in mail service for the web end-to-end run: takes any message without a sign-in and writes it
// to a folder as <number>.eml, where a test reads the link in it. Only on this machine (127.0.0.1).
//
// `node scripts/fake-smtp.mjs <port> <folder>`, then run the API with
//   SMTP_HOST=127.0.0.1 SMTP_PORT=<port> MAIL_FROM=calmnote@example.test WEB_URL=<the web version>
import { renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const port = Number(process.argv[2]);
const folder = process.argv[3] ?? ".";
let count = 0;

createServer((socket) => {
  /** @param {string} line */
  const say = (line) => socket.write(`${line}\r\n`);
  let pending = "";
  /** @type {string[] | null} */
  let message = null;
  socket.setEncoding("utf8");
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    pending += chunk;
    for (let end = pending.indexOf("\r\n"); end >= 0; end = pending.indexOf("\r\n")) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 2);
      if (message) {
        if (line !== ".") {
          message.push(line.replace(/^\./, ""));
          continue;
        }
        // written under another name first, so a reader never sees half a message
        const file = join(folder, `${++count}.eml`);
        writeFileSync(`${file}.part`, message.join("\r\n"));
        renameSync(`${file}.part`, file);
        message = null;
        say("250 ok");
      } else if (/^DATA$/i.test(line)) {
        message = [];
        say("354 go ahead");
      } else if (/^QUIT$/i.test(line)) {
        say("221 bye");
        socket.end();
      } else say("250 ok");
    }
  });
  say("220 stand-in mail service");
}).listen(port, "127.0.0.1");
