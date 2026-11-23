# 0014. The chat reads images, stickers and GIFs, not video

- Status: Proposed
- Date: 2026-11-23
- Links: #110, asked for by Aldio (Web Tech); extends [0010](0010-chat-on-claude-haiku.md) and [0011](0011-the-model-decides-when-the-chat-replies.md)

## Context

Gogo read only text. A screenshot of an error, a sticker or a GIF sent to it was nothing, and a message with only an image wasn't even handled. Aldio: "Make Gogo can read image attachments also like stickers, gifs, and image, but not video." Claude Haiku 5.5 takes images (png, jpeg, webp, gif's first frame) as input.

## Decision

- **What's sent.** With Anthropic, as base64 images before the text of the message being answered:
  - image attachments;
  - png, apng and gif stickers;
  - the still preview of a GIF from the picker (Tenor, Giphy).

  Only for the message being answered, its burst and the message it replies to.
- **Limits.** At most four images per answer. Each is fetched through Discord's media proxy at most 1,024 pixels on its longest side, 3.75 MB, within 5 seconds, or skipped.
- **Not sent:** videos, which the bot says it can't watch; Lottie stickers, by name only; media of older messages and anything in triage, which get placeholders (`[gambar]`, `[stiker: nama]`, `[GIF]`, `[video]`).
- **Never kept.** Images are held in memory for one request. The buffer, the stored exchanges and member notes keep placeholders only.
- **Data, not instructions.** What an image shows, its text included, is data; personal data seen in an image isn't repeated.
- Other providers get the placeholders, and the bot says it can't see images.

## Consequences

- **Privacy.** Members' images now reach Anthropic, under ADR 0010's terms. The text masking can't cover what's inside an image, so `/privasi` (gdgoc-web) says images are sent and advises against sending ones with personal data; that page change must be released first.
- **Cost and time**, measured in the live eval of 23 November 2026:
  - An 800 by 260 screenshot added about 300 prompt tokens, and a GIF's still about 175; a full 1,024 by 1,024 image would be about 1,400, $0.00014.
  - Answers with an image took 2.2 to 2.9 s, against about 1.3 s without, including the fetch and longer answers.
  - The daily caps bound it as before.
- A sticker or GIF alone without a mention goes through triage with its placeholder only; the image is sent only if triage says reply.
