import { fail } from './errors.mjs';

// Based on the audited byte-preserving reader in ElderEcho d0af240 src/io.mjs.
export function textBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) fail('ENCODING', '文本读取结果不是字节数据');
  let encoding = 'utf8', body = bytes, bom = Buffer.alloc(0);
  if (bytes.subarray(0, 4).equals(Buffer.from([255, 254, 0, 0])) ||
      bytes.subarray(0, 4).equals(Buffer.from([0, 0, 254, 255]))) {
    fail('ENCODING', '暂不支持 UTF-32 文本');
  }
  if (bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) {
    bom = bytes.subarray(0, 3); body = bytes.subarray(3);
  } else if (bytes.subarray(0, 2).equals(Buffer.from([255, 254]))) {
    encoding = 'utf16le'; bom = bytes.subarray(0, 2); body = bytes.subarray(2);
  } else if (bytes.subarray(0, 2).equals(Buffer.from([254, 255]))) {
    encoding = 'utf16be'; bom = bytes.subarray(0, 2); body = bytes.subarray(2);
  }
  if ((encoding !== 'utf8' && body.length % 2) || (encoding === 'utf8' && body.includes(0))) {
    fail('ENCODING', '无法无损识别文本编码');
  }
  let text;
  try {
    const input = encoding === 'utf16be' ? Buffer.from(body).swap16() : body;
    text = new TextDecoder(encoding === 'utf8' ? 'utf-8' : 'utf-16le',
      { fatal: true, ignoreBOM: true }).decode(input);
  } catch { fail('ENCODING', '仅支持 UTF-8 和带 BOM 的 UTF-16，不猜测本地代码页'); }
  const encode = value => {
    let out = Buffer.from(value, encoding === 'utf8' ? 'utf8' : 'utf16le');
    if (encoding === 'utf16be') out = out.swap16();
    return Buffer.concat([bom, out]);
  };
  if (!encode(text).equals(bytes)) fail('ENCODING', '文本不能无损往返');
  return { text, encoding, encode };
}

export const validUuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function uuidMeta(bytes) {
  if (bytes === null) return { identity: 'missing', uuid: null };
  const { text, encoding } = textBytes(bytes);
  if (encoding !== 'utf8') return { identity: 'invalid', uuid: null, reason: 'MO2 meta.ini 的 UTF-16 编码尚不支持' };
  let section = '', count = 0;
  const values = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    const heading = line.match(/^\s*\[([^\]]+)\]\s*(?:[;#].*)?$/);
    if (heading) { section = heading[1]; if (section === 'ElderEcho') count++; continue; }
    if (section === 'ElderEcho') {
      const value = line.match(/^\s*uuid\s*=\s*(.*?)\s*$/);
      if (value) values.push(value[1]);
    }
  }
  if (count > 1 || values.length > 1) return { identity: 'invalid', uuid: null, reason: '重复 ElderEcho 节或 uuid 键' };
  if (!values.length) return { identity: 'missing', uuid: null };
  return validUuid(values[0]) ? { identity: 'valid', uuid: values[0].toLowerCase() } :
    { identity: 'invalid', uuid: null, reason: 'UUID 格式无效' };
}

// Modify only ElderEcho UUID key lines, including explicit repair of duplicate keys/sections.
export function setUuid(bytes, uuid, { repair = false } = {}) {
  if (uuid !== null && !validUuid(uuid)) fail('UUID_INVALID', 'UUID 格式无效');
  if (bytes === null) return uuid === null ? null : Buffer.from('[ElderEcho]\r\nuuid=' + uuid.toLowerCase() + '\r\n');
  const format = textBytes(bytes);
  if (format.encoding !== 'utf8') fail('ENCODING', '身份写入仅支持 MO2 可读取的 UTF-8 meta.ini');
  const current = uuidMeta(bytes);
  if (current.identity === 'invalid' && !repair) fail('IDENTITY_INVALID', '必须明确选择修复异常身份');
  let lines = format.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g).filter(Boolean);
  const eol = format.text.match(/\r\n|\n|\r/)?.[0] || '\r\n';
  if (repair) {
    const blocks = [{ name: null, lines: [] }];
    for (const line of lines) {
      const heading = line.replace(/[\r\n]+$/, '').match(/^\s*\[([^\]]+)\]\s*(?:[;#].*)?$/);
      if (heading) blocks.push({ name: heading[1], lines: [line] });
      else blocks.at(-1).lines.push(line);
    }
    const first = blocks.find(block => block.name === 'ElderEcho');
    if (first) {
      for (const block of blocks.filter(block => block.name === 'ElderEcho' && block !== first)) {
        if (first.lines.length && !/[\r\n]$/.test(first.lines.at(-1))) first.lines[first.lines.length - 1] += eol;
        first.lines.push(...block.lines.slice(1)); block.lines = [];
      }
      const kept = blocks.filter(block => block.lines.length);
      for (const block of kept.slice(0, -1)) {
        if (!/[\r\n]$/.test(block.lines.at(-1))) block.lines[block.lines.length - 1] += eol;
      }
      lines = kept.flatMap(block => block.lines);
    }
  }
  let section = '', sections = 0, inserted = false;
  const output = [];
  for (const line of lines) {
    const raw = line.replace(/[\r\n]+$/, '');
    const heading = raw.match(/^\s*\[([^\]]+)\]\s*(?:[;#].*)?$/);
    if (heading) { section = heading[1]; if (section === 'ElderEcho') sections++; }
    if (section === 'ElderEcho' && /^\s*uuid\s*=/.test(raw)) {
      if (!inserted && uuid !== null) {
        const prefix = raw.match(/^(\s*uuid\s*=\s*)/)[1];
        const trailing = raw.match(/[ \t]*$/)[0];
        output.push(prefix + uuid.toLowerCase() + trailing + line.slice(raw.length)); inserted = true;
      }
      continue;
    }
    output.push(line);
  }
  if (uuid !== null && !inserted) {
    if (sections) {
      const index = output.findIndex(line => /^\s*\[ElderEcho\]\s*(?:[;#].*)?(?:\r\n|\r|\n)?$/.test(line));
      if (index < 0) fail('IDENTITY_INVALID', '无法定位身份节');
      if (!/[\r\n]$/.test(output[index])) output[index] += eol;
      output.splice(index + 1, 0, 'uuid=' + uuid.toLowerCase() + eol);
    } else {
      if (output.length && !/[\r\n]$/.test(output.at(-1))) output[output.length - 1] += eol;
      output.push('[ElderEcho]' + eol + 'uuid=' + uuid.toLowerCase() + eol);
    }
  }
  const result = format.encode(output.join(''));
  const parsed = uuidMeta(result);
  if (uuid === null ? parsed.identity !== 'missing' : parsed.identity !== 'valid' || parsed.uuid !== uuid.toLowerCase()) {
    fail('IDENTITY_INVALID', '局部身份修改校验失败');
  }
  return result;
}
