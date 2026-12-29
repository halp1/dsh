const encoder = new TextEncoder()

const sha256 = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value))

export async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
  if (!token) return false
  // Hashing first gives timingSafeEqual the equal lengths it requires.
  const [given, expected] = await Promise.all([
    sha256(request.headers.get('Authorization') ?? ''),
    sha256(`Bearer ${token}`),
  ])
  return crypto.subtle.timingSafeEqual(given, expected)
}
