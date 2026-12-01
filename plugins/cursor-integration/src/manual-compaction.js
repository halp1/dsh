export const name = 'cursor-manual-compaction';
export const inject = ['commands', 'compaction'];

const failures = new Map([
  ['busy', 'A task is running in this session. Wait for it to finish before compacting.'],
  ['cancelled', 'Compaction cancelled.'],
  ['changed', 'Session history changed during compaction. Run /compact again.'],
  ['summary', 'No usable compaction summary was generated. Check the session log.'],
  ['commit', 'Summary replacement did not finish. Check the current session.'],
  ['persistence', 'Summary generated, but saving the session failed.'],
]);
const success = text => ({ kind: 'success', text });
const failure = text => ({ kind: 'error', text });

export function apply(ctx) {
  const active = new Map();
  const lifetime = new AbortController();

  function handler({ agent, commandId, rawInput, signal }) {
    signal.throwIfAborted();
    lifetime.signal.throwIfAborted();
    const input = rawInput.trim();
    const session = agent.session;
    const previous = active.get(session);
    if (input === 'cancel') {
      if (!previous) return failure('No manual compaction is running in this session.');
      if (previous.ended()) return failure('Compaction finished, saving results.');
      previous.controller.abort();
      return success('Cancelling compaction.');
    }
    if (input) return failure('Usage: /compact or /compact cancel');
    if (previous) return failure('This session is already compacting. Use /compact cancel to stop it.');

    const controller = new AbortController();
    const background = AbortSignal.any([controller.signal, lifetime.signal]);
    const firstSeq = session.seq;
    const job = {
      controller,
      ended() {
        for (let seq = firstSeq; seq < session.seq; seq++) {
          const event = session.eventAt(seq);
          if (event.type === 'compaction/end' && event.data.sourceCommandId === commandId) return true;
        }
        return false;
      },
    };
    active.set(session, job);
    let started = false;
    const run = async () => {
      try {
        // DSH acquires maintenance and emits compaction/start synchronously before awaiting the summarizer.
        const pending = ctx.compaction.compactNow(agent, background, commandId);
        for (let seq = firstSeq; seq < session.seq; seq++) {
          const event = session.eventAt(seq);
          if (event.type === 'compaction/start' && event.data.sourceCommandId === commandId) {
            started = true;
            break;
          }
        }
        const result = await pending;
        return result === null
          ? success('No history to compact.')
          : { ...success('Compaction complete.'), sourceEventSeq: result.summarySeq };
      } catch (error) {
        const message = background.aborted ? failures.get('cancelled') :
          error?.name === 'ManualCompactionError' ? failures.get(error.code) : undefined;
        if (error?.code === 'persistence' || started && !job.ended()) {
          ctx.logger.warn('Manual compaction ended: ' + (message ?? 'Could not record the compaction result.'));
        }
        return failure(message ?? 'Manual compaction failed. Check the session log.');
      } finally {
        active.delete(session);
      }
    };
    job.done = run();
    return started ? success('Compacting in the background. Progress shows below the input, and /compact cancel stops it.') : job.done;
  }

  ctx.effect(function* () {
    yield async () => {
      lifetime.abort();
      await Promise.allSettled([...active.values()].map(job => job.done));
    };
    yield ctx.commands.register({
      definitionId: 'dsh-cursor-integration/manual-compaction',
      name: 'compact',
      description: 'Compact session history in the background',
      input: { hint: '[cancel]' },
      handler,
    });
  }, 'background manual compaction');
}
