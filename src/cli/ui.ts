const useColor = () => Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const wrap = (code: string, end: string) => (s: string) => (useColor() ? `\u001b[${code}m${s}\u001b[${end}m` : s);

export const c = {
  bold: wrap('1', '22'),
  dim: wrap('2', '22'),
  green: wrap('32', '39'),
  red: wrap('31', '39'),
  yellow: wrap('33', '39'),
  cyan: wrap('36', '39'),
};

export const ok = (s: string) => `${c.green('✓')} ${s}`;
export const fail = (s: string) => `${c.red('✗')} ${s}`;
export const warn = (s: string) => `${c.yellow('!')} ${s}`;

export const yesNo = (v: boolean | undefined) => (v === undefined ? c.yellow('Unknown') : v ? 'Yes' : c.red('No'));
