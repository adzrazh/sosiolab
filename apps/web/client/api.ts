export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    const headers = new Headers(options.headers);
    if (!(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    response = await fetch(`/api/v1${path}`, {
      ...options,
      credentials: 'same-origin',
      headers,
    });
  } catch {
    throw new ApiError(0, 'network_unavailable', 'Server belum dapat dijangkau. Periksa koneksi lokal, lalu coba lagi.');
  }
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } }).error;
    throw new ApiError(response.status, error?.code ?? 'request_failed', error?.message ?? 'Permintaan belum berhasil. Silakan coba lagi.');
  }
  return body as T;
}

export const failureMessage = (error: unknown): string => error instanceof Error ? error.message : 'Permintaan belum berhasil.';
