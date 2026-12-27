# dsh-plugin-media-input

Audio and video input for the models in DeepSeek Harness. DSH itself only sends
text and images, and turns every other attachment into a file path.

| Route | Attached audio | Attached video | `read_media` |
| --- | --- | --- | --- |
| Gemini through `dsh-bundle-antigravity-acp` | native | native | answers from the native clip |
| ChatGPT models that list audio, such as GPT-6.3 Astra | native | up to 24 frames and native audio | frames and native audio |
| Other models that accept images, including Cursor and Claude | file path only | through `read_media` | frames only |

`read_media` takes a path, an optional question, a time range, a frame count or
`fps`, and a `crop` to zoom in. One call returns up to 60 frames.

## Requirements

`ffmpeg` and `ffprobe`, from `PATH` or Homebrew. Set `ffmpegPath` and
`ffprobePath` in the plugin config to use others.

## How it works

- DSH replaces attached files with a line of text before an adapter runs. The
  plugin remembers which attachment each line stands for and puts the media back.
- ChatGPT: `dsh-plugin-subscriptions` calls the `mediaInput` service for models
  whose catalog entry lists audio.
- Gemini: `AgentLink.prompt` of `dsh-bundle-antigravity-acp` is wrapped to add
  audio and video blocks. Its server drops media in tool results, so `read_media`
  asks the same model about the clip in a separate request and returns the answer.

## Limits

- 20 minutes per clip, and 20 minutes of audio per ChatGPT request. The newest
  recordings are kept and the model is told what was left out.
- Gemini accepts 20 MB per file. Larger videos and formats other than MP4 and
  MOV are re-encoded.
- ChatGPT models watch video as timestamped frames and sound inside the tool
  result. The Codex CLI does the same through OpenAI's hosted Video Understanding
  tool, but `read_media` decodes locally and does not store the file with OpenAI.
- One request holds up to 72 frames from attached videos.
- The Cursor SDK accepts images only.
