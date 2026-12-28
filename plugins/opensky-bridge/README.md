# dsh-plugin-opensky-bridge

Lets [Opensky](https://github.com/saadkamal/opensky) use the models configured in
DeepSeek Harness. The plugin adds an OpenAI-compatible endpoint to the DSH web
server and passes each request to the DSH model service.

## Connect Opensky

1. Copy the key, which is created the first time the plugin loads:
   ```sh
   pbcopy < ~/.dsh/opensky-bridge/token
   ```
2. In Opensky, open **Settings → Your AI → Switch** and choose **Connect your own server**.
3. Enter `http://127.0.0.1:3080/opensky/v1` and the key, then pick a model.

Models are named `<provider>/<model>`. Only models that report image input are
listed. DSH does not report tool support, so a listed model can still turn out
to be unable to act.

## Configuration

```yaml
- id: opensky-bridge
  config:
    reasoningEffort: low        # used when a model offers it, "default" keeps the model's own
    providers: [claude, codex]  # limits the model list, default is every provider except antigravity-cli
```

To replace the key, delete the token file and restart DSH.

## Behavior

- Screenshots go to whichever provider serves the chosen model. Every round of
  actions is one model call and counts toward that provider's usage.
- DSH adapters only read images from the attachment store, which never deletes
  anything. The plugin removes each screenshot when its request ends. A crash in
  the middle of a request can leave one behind, and adapters that resize images
  keep the resized copy in the DSH cache.
- Opensky drops the reasoning state some models need after a tool call, so the
  plugin remembers the last 200 tool-call replies in memory.
- Output limits below 4096 tokens are raised, because reasoning counts toward them.
  Models that report no limit of their own get none.
- Live conversation mode is not supported. Opensky transcribes speech locally.

## Tests

```sh
pnpm --filter dsh-plugin-opensky-bridge test
```
