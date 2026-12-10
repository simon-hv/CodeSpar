/**
 * Reads an NDJSON response body, calling `onLine` with each parsed JSON value. Partial lines are
 * buffered across chunks; blank and unparsable lines are skipped.
 */
export async function readNdjson(
  body: ReadableStream<Uint8Array>,
  onLine: (value: unknown) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const splitter = createLineSplitter(onLine);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    splitter.push(decoder.decode(value, { stream: true }));
  }
  splitter.push(decoder.decode());
  splitter.flush();
}

export function createLineSplitter(onLine: (value: unknown) => void) {
  let buffer = '';
  const emit = (line: string) => {
    if (!line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return; // ignore malformed lines
    }
    onLine(value);
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        emit(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    },
    flush() {
      emit(buffer);
      buffer = '';
    },
  };
}
