import crypto from "crypto";

export function parseSrt(srtText) {
  return srtText
    .trim()
    .split(/\n\s*\n/g)
    .map((block) => {
      const lines = block.split(/\n/).map((line) => line.trimEnd());
      if (lines.length < 3) {
        return null;
      }

      const timeLine = lines[1];
      const [start, end] = timeLine.split(/\s+-->\s+/);
      if (!start || !end) {
        return null;
      }

      return {
        id: Number(lines[0]),
        start,
        end,
        startSeconds: parseTimestamp(start),
        endSeconds: parseTimestamp(end),
        text: lines.slice(2).join("\n").trim()
      };
    })
    .filter(Boolean);
}

export function serializeSrt(cues) {
  return cues
    .map((cue, index) => {
      const id = cue.id ?? index + 1;
      return `${id}\n${cue.start} --> ${cue.end}\n${cue.text}`;
    })
    .join("\n\n");
}

function parseTimestamp(value) {
  const [hours, minutes, secondsPart] = value.split(":");
  const [seconds, milliseconds] = secondsPart.split(",");
  return (
    Number(hours) * 3600 +
    Number(minutes) * 60 +
    Number(seconds) +
    Number(milliseconds) / 1000
  );
}

export function serializeCueKey(input) {
  return crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
