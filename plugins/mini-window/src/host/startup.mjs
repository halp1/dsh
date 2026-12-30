/**
 * Wait until DSH's startup plugins settle. The web server listens before its page
 * route and client plugins register, so loading earlier gets a 404 or partial page.
 * The cap keeps one stuck plugin from blocking the companion.
 * @returns {Promise<boolean>} false when aborted.
 */
export function startupSettled(loader, signal, waitMs = 30_000) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(!signal.aborted) }
    const timer = setTimeout(finish, waitMs)
    signal.addEventListener('abort', finish, { once: true })
    Promise.resolve(loader?.await()).then(finish, finish)
  })
}
