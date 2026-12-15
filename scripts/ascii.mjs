const UNICODE_SWITCH = ['1', 'true', 'yes', 'on'];

function rawAllowed() {
  return UNICODE_SWITCH.includes((process.env.TELL_TEXT_UNICODE ?? '').trim().toLowerCase());
}

function escapeNonAscii(text) {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 127) {
      out += char;
      continue;
    }
    out += code <= 0xffff
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : `\\u{${code.toString(16)}}`;
  }
  return out;
}

export function asciiSafe(text) {
  return rawAllowed() ? text : escapeNonAscii(text);
}

export function emit(text) {
  process.stdout.write(asciiSafe(text));
}

export function emitError(text) {
  process.stderr.write(asciiSafe(text));
}
