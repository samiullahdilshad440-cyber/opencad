/**
 * Fields: text that fills itself in. A field is written into an MTEXT value
 * in AutoCAD's field-code form, e.g.
 *
 *   %<\AcVar Date \f "M/d/yyyy">%
 *   %<\AcObjProp Object(%<\_ObjId 2F>%).Area \f "%lu2%pr2">%
 *
 * The object keeps the code; the text it shows is the value from the last
 * update (UPDATEFIELD), stored alongside in `fields`. "####" means the field
 * has not been evaluated yet, or its object is gone.
 */

export interface FieldSpan { start: number; end: number; code: string }

/** The top-level field codes in a value (nested ones stay inside their parent). */
export const fieldSpans = (v: string): FieldSpan[] => {
  if (!v.includes('%<')) return [];
  const out: FieldSpan[] = [];
  let depth = 0, start = -1;
  for (let i = 0; i < v.length - 1; i++) {
    if (v[i] === '%' && v[i + 1] === '<') { if (depth++ === 0) start = i; i++; }
    else if (v[i] === '>' && v[i + 1] === '%' && depth > 0) {
      if (--depth === 0) out.push({ start, end: i + 2, code: v.slice(start + 2, i) });
      i++;
    }
  }
  return out;
};

export const hasFields = (v: string): boolean => fieldSpans(v).length > 0;

/** The value with every field replaced by its last value. */
export const fieldText = (v: string, values?: readonly string[]): string => {
  const spans = fieldSpans(v);
  if (!spans.length) return v;
  let out = '', k = 0;
  spans.forEach((sp, i) => { out += v.slice(k, sp.start) + (values?.[i] ?? '####'); k = sp.end; });
  return out + v.slice(k);
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n: number) => String(n).padStart(2, '0');

/** A date in a field format (yyyy yy MMMM MMM MM M dddd ddd dd d HH H hh h mm ss tt). */
export const formatFieldDate = (d: Date, f: string): string =>
  f.replace(/yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|ss|tt/g, (t) => {
    const h12 = d.getHours() % 12 || 12;
    switch (t) {
      case 'yyyy': return String(d.getFullYear());
      case 'yy': return two(d.getFullYear() % 100);
      case 'MMMM': return MONTHS[d.getMonth()]!;
      case 'MMM': return MONTHS[d.getMonth()]!.slice(0, 3);
      case 'MM': return two(d.getMonth() + 1);
      case 'M': return String(d.getMonth() + 1);
      case 'dddd': return DAYS[d.getDay()]!;
      case 'ddd': return DAYS[d.getDay()]!.slice(0, 3);
      case 'dd': return two(d.getDate());
      case 'd': return String(d.getDate());
      case 'HH': return two(d.getHours());
      case 'H': return String(d.getHours());
      case 'hh': return two(h12);
      case 'h': return String(h12);
      case 'mm': return two(d.getMinutes());
      case 'ss': return two(d.getSeconds());
      default: return d.getHours() < 12 ? 'AM' : 'PM';
    }
  });
