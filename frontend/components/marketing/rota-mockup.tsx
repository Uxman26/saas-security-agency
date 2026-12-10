'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  CalendarPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Pencil,
  Sparkles,
  Undo2,
} from 'lucide-react';

/**
 * A static, made-up rota drawn in the style of the real rota screen, for the marketing
 * site. Every name, site and figure here is invented. It is laid out at a fixed design
 * width and scaled to fit its container, so it reads like a screenshot at any size.
 */

const DESIGN_WIDTH = 1300;

type ShiftType = 'morning' | 'afternoon' | 'evening' | 'night';
type Att = { text: string; tone: 'ok' | 'late' | 'warn' } | null;
type Shift = { start: string; end: string; site: string; type: ShiftType; att?: Att; note?: string; alert?: boolean };
type Employee = {
  name: string;
  role: string;
  avatar: string;
  rate: number;
  charge: number;
  days: Array<Shift[]>;
};

const DAYS = [
  ['Monday', '12/01/2026'],
  ['Tuesday', '13/01/2026'],
  ['Wednesday', '14/01/2026'],
  ['Thursday', '15/01/2026'],
  ['Friday', '16/01/2026'],
  ['Saturday', '17/01/2026'],
  ['Sunday', '18/01/2026'],
] as const;

const TYPE_STYLE: Record<ShiftType, { bar: string; badge: string; label: string }> = {
  morning: { bar: '#3b82f6', badge: 'bg-[#1e3a8a] text-[#93c5fd]', label: 'MORNING' },
  afternoon: { bar: '#a855f7', badge: 'bg-[#713f12] text-[#fcd34d]', label: 'AFTERNOON' },
  evening: { bar: '#ec4899', badge: 'bg-[#4c1d95] text-[#c4b5fd]', label: 'EVENING' },
  night: { bar: '#ef4444', badge: 'bg-black text-white', label: 'NIGHT' },
};

const S = (start: string, end: string, site: string, type: ShiftType, extra: Partial<Shift> = {}): Shift => ({
  start,
  end,
  site,
  type,
  ...extra,
});
const onTime: Att = { text: 'Attendance: On time', tone: 'ok' };

const EMPLOYEES: Employee[] = [
  {
    name: 'James Carter',
    role: 'Staff',
    avatar: '#8b5cf6',
    rate: 12.5,
    charge: 19,
    days: [
      [S('20:00', '08:00', 'Riverside Plaza', 'night', { att: onTime })],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening', { att: { text: 'Attendance: Late 15 mins', tone: 'late' }, note: 'Note: traffic on the ring road' })],
      [S('17:00', '00:00', 'City Arena Event', 'evening')],
      [S('18:00', '01:00', 'City Arena Event', 'evening')],
      [],
      [],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening')],
    ],
  },
  {
    name: 'Amira Khan',
    role: 'Staff',
    avatar: '#10b981',
    rate: 12.5,
    charge: 19,
    days: [
      [],
      [],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening')],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening')],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening')],
      [S('19:00', '07:00', 'Harbour Hotel', 'evening')],
      [],
    ],
  },
  {
    name: 'Daniel Okafor',
    role: 'Staff',
    avatar: '#3b82f6',
    rate: 12,
    charge: 18.5,
    days: [
      [],
      [S('20:00', '08:00', 'Riverside Plaza', 'night', { alert: true, att: { text: 'Attendance not marked', tone: 'warn' } })],
      [S('20:00', '08:00', 'Riverside Plaza', 'night')],
      [S('20:00', '08:00', 'Riverside Plaza', 'night')],
      [S('20:00', '08:00', 'Riverside Plaza', 'night')],
      [],
      [],
    ],
  },
  {
    name: 'Sofia Rossi',
    role: 'Door Supervisor',
    avatar: '#ec4899',
    rate: 14,
    charge: 21,
    days: [
      [],
      [],
      [],
      [S('23:00', '07:00', 'Kingsway Offices', 'night')],
      [],
      [S('20:00', '08:00', 'Northgate Retail', 'night')],
      [S('20:00', '08:00', 'Northgate Retail', 'night')],
    ],
  },
  {
    name: 'Liam Walsh',
    role: 'Staff',
    avatar: '#06b6d4',
    rate: 12.5,
    charge: 19,
    days: [
      [],
      [S('08:00', '20:00', 'Docklands Hub', 'morning', { att: onTime })],
      [S('08:00', '20:00', 'Docklands Hub', 'morning', { att: { text: 'Attendance: Late 9 mins', tone: 'late' } })],
      [S('18:00', '01:00', 'City Arena Event', 'evening')],
      [S('12:30', '17:30', 'City Arena', 'afternoon'), S('17:30', '01:15', 'City Arena Banqueting', 'evening')],
      [],
      [S('11:00', '23:15', 'City Arena Banqueting', 'morning')],
    ],
  },
  {
    name: 'Priya Patel',
    role: 'Staff',
    avatar: '#f59e0b',
    rate: 12,
    charge: 18.5,
    days: [
      [],
      [],
      [],
      [S('08:00', '20:00', 'Docklands Hub', 'morning')],
      [S('12:30', '17:30', 'City Arena', 'afternoon')],
      [S('07:00', '12:30', 'City Arena Banqueting', 'morning')],
      [],
    ],
  },
];

function mins(t: string) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
function shiftHours(s: Shift) {
  let d = mins(s.end) - mins(s.start);
  if (d <= 0) d += 24 * 60;
  return d / 60;
}
function fmtHours(h: number) {
  const whole = Math.floor(h + 1e-9);
  const m = Math.round((h - whole) * 60);
  return m ? `${whole} hrs ${m} mins` : `${whole} hrs`;
}
const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const initials = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

const rows = EMPLOYEES.map((e) => {
  const hours = e.days.flat().reduce((sum, s) => sum + shiftHours(s), 0);
  return { ...e, hours, payable: hours * e.rate, chargeable: hours * e.charge };
});
const dayTotals = DAYS.map((_, i) => EMPLOYEES.reduce((sum, e) => sum + e.days[i].reduce((a, s) => a + shiftHours(s), 0), 0));
const totalHours = rows.reduce((a, r) => a + r.hours, 0);
const totalPayable = rows.reduce((a, r) => a + r.payable, 0);
const totalChargeable = rows.reduce((a, r) => a + r.chargeable, 0);

const GRID = '150px repeat(7, minmax(0, 1fr)) 62px 62px 66px 78px';
const btn =
  'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/15 bg-[#111827] px-2 py-1 text-[10.5px] font-medium text-white/90';
const select =
  'flex w-[92px] shrink-0 items-center justify-between whitespace-nowrap rounded border border-white/15 bg-[#111827] px-1.5 py-1 text-[9.5px] text-white/85';

function ShiftCard({ s }: { s: Shift }) {
  const st = TYPE_STYLE[s.type];
  return (
    <div
      className={
        'overflow-hidden rounded-[3px] border bg-[#151c2c] ' +
        (s.alert ? 'border-dashed border-red-500 bg-[#3a1620]' : 'border-white/10')
      }
    >
      <div className="h-[3px]" style={{ background: st.bar }} />
      <div className="px-1 pb-1 pt-0.5">
        <div className="flex items-center justify-between gap-0.5 whitespace-nowrap">
          <span className="text-[9.5px] font-bold tracking-tight text-white">
            {s.start}–{s.end}
          </span>
          <span className={'shrink-0 rounded-[2px] px-0.5 text-[5.5px] font-bold leading-[10px] ' + st.badge}>{st.label}</span>
        </div>
        <div className="text-[9px] font-bold uppercase leading-[11px] text-white/90">{s.site}</div>
        {s.att ? (
          <div
            className={
              'mt-0.5 text-[7.5px] font-semibold ' +
              (s.att.tone === 'ok' ? 'text-emerald-400' : s.att.tone === 'late' ? 'text-amber-400' : 'text-red-400')
            }
          >
            {s.att.text}
          </div>
        ) : null}
        {s.note ? <div className="truncate text-[7.5px] italic text-white/60">{s.note}</div> : null}
      </div>
    </div>
  );
}

function RotaScreen() {
  return (
    <div className="bg-[#0f1624] p-4 font-sans text-white" style={{ width: DESIGN_WIDTH }}>
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-1.5 text-[12px] text-white/80">
            <ArrowLeft className="size-3.5" /> Back
          </div>
          <div className="mt-2 flex items-center gap-2 text-[17px] font-bold">
            January Week 2 <Pencil className="size-3.5 text-white/60" />
          </div>
          <div className="mt-1 text-[11px] text-white/70">Mon 12/01/2026 – Sun 18/01/2026 | 7 days | 6 employees</div>
        </div>
        <div className="flex gap-2">
          <span className={btn}>
            <Sparkles className="size-3" /> AI Rota
          </span>
          <span className={btn}>Attendance report</span>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="shrink-0 whitespace-nowrap rounded-md bg-[#F45100] px-2.5 py-1 text-[10.5px] font-semibold">Add Staff</span>
          <span className="flex shrink-0 whitespace-nowrap rounded-md border border-white/15 bg-[#111827] p-0.5 text-[10.5px]">
            <span className="rounded bg-white/15 px-2 py-0.5 font-semibold">Table</span>
            <span className="px-2 py-0.5 text-white/80">Timeline</span>
          </span>
          <span className={btn}>
            <ArrowUpDown className="size-3" /> Reorder employees
          </span>
          <span className={btn}>
            <CalendarPlus className="size-3" /> Add days
          </span>
          <span className={btn + ' text-white/40'}>
            <Undo2 className="size-3" /> Undo
          </span>
          <span className={btn}>
            <Download className="size-3" /> Export rota <ChevronDown className="size-3" />
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {['Status: All', 'Job title: All', 'Site: All', 'Contractor: All', 'Shift: All'].map((f) => (
            <span key={f} className={select}>
              {f} <ChevronDown className="size-3" />
            </span>
          ))}
          <span className="shrink-0 whitespace-nowrap rounded-md bg-[#F45100] px-2.5 py-1 text-[10.5px] font-semibold">Publish</span>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={btn}>
            <ChevronLeft className="size-3" /> View Previous Rota
          </span>
          <span className={btn + ' text-white/40'}>
            View Next Rota <ChevronRight className="size-3" />
          </span>
          <span className={btn}>Select employees</span>
        </div>
        <div className="flex items-center gap-2 whitespace-nowrap text-[10px]">
          <span className={btn}>Unpublish</span>
          <span className="rounded bg-[#111827] px-2 py-1 text-white/85">Total {fmtHours(totalHours)} (excl. breaks)</span>
          <span className="rounded bg-[#14532d]/70 px-2 py-1 text-emerald-200">Payable {gbp(totalPayable)}</span>
          <span className="rounded bg-[#1e3a8a]/70 px-2 py-1 text-sky-200">Chargeable {gbp(totalChargeable)}</span>
        </div>
      </div>

      <div className="mt-3 overflow-hidden rounded-md border border-white/10">
        <div className="grid bg-[#1a2236] text-center" style={{ gridTemplateColumns: GRID }}>
          <div className="flex items-center gap-1.5 border-r border-white/10 p-2">
            <span className="flex-1 rounded border border-white/15 bg-[#111827] px-2 py-1 text-left text-[10px] text-white/60">
              Search staff by name
            </span>
            <span className="flex size-5 items-center justify-center rounded bg-[#F45100]">
              <ArrowUpDown className="size-3" />
            </span>
          </div>
          {DAYS.map(([d, date]) => (
            <div key={d} className="border-r border-white/10 py-2">
              <div className="text-[11px] font-bold">{d}</div>
              <div className="text-[9px] text-white/70">{date}</div>
            </div>
          ))}
          <div className="border-r border-white/10 py-2 text-[9px] font-bold leading-[11px]">
            Total
            <br />
            hours
          </div>
          <div className="border-r border-white/10 py-2 text-[9px] font-bold">Payable</div>
          <div className="border-r border-white/10 py-2 text-[9px] font-bold">Chargeable</div>
          <div className="py-2 text-[9px] font-bold leading-[11px]">
            Status
            <div className="text-[7.5px] font-semibold text-emerald-400">6/6 published</div>
          </div>
        </div>

        {rows.map((r) => (
          <div
            key={r.name}
            className="grid border-t border-white/10 bg-[#121a2a]"
            style={{ gridTemplateColumns: GRID }}
          >
            <div className="flex items-start gap-2 border-l-2 border-r border-l-emerald-500 border-r-white/10 p-2">
              <span
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-[9px] font-bold"
                style={{ background: r.avatar }}
              >
                {initials(r.name)}
              </span>
              <div>
                <div className="text-[10.5px] font-bold leading-tight">{r.name}</div>
                <div className="text-[8.5px] text-white/60">{r.role}</div>
              </div>
            </div>
            {r.days.map((list, i) => (
              <div key={i} className="flex min-h-[74px] flex-col gap-1 border-r border-white/10 p-1">
                {list.map((s, j) => (
                  <ShiftCard key={j} s={s} />
                ))}
                <div className="text-center text-[10px] leading-none text-white/30">+</div>
              </div>
            ))}
            <div className="border-r border-white/10 p-1.5 text-center text-[9px] font-bold">
              {fmtHours(r.hours)}
              <div className="mx-auto mt-1 w-fit rounded border border-white/15 bg-[#111827] px-1 text-[7px] font-medium">
                Breakdown
              </div>
            </div>
            <div className="border-r border-white/10 p-1.5 text-center text-[9px] font-semibold">{gbp(r.payable)}</div>
            <div className="border-r border-white/10 p-1.5 text-center text-[9px] font-semibold">{gbp(r.chargeable)}</div>
            <div className="flex flex-col items-center gap-1 p-1.5">
              <span className="w-full rounded bg-[#F45100] text-center text-[7.5px] font-semibold leading-[13px]">✓ Published</span>
              <span className="w-full rounded bg-[#F45100]/35 text-center text-[7.5px] leading-[13px] text-white/50">Publish</span>
              <span className="w-full rounded border border-white/15 bg-[#111827] text-center text-[7.5px] font-semibold leading-[13px]">
                Unpublish
              </span>
            </div>
          </div>
        ))}

        <div className="grid bg-[#2a3a63] text-center text-[10px] font-bold" style={{ gridTemplateColumns: GRID }}>
          <div className="border-r border-white/10 py-2.5">Daily total</div>
          {dayTotals.map((h, i) => (
            <div key={i} className="border-r border-white/10 py-2.5">
              {fmtHours(h)}
            </div>
          ))}
          <div className="border-r border-white/10 py-2.5 text-[8.5px]">{fmtHours(totalHours)}</div>
          <div className="border-r border-white/10 py-2.5 text-[8.5px]">{gbp(totalPayable)}</div>
          <div className="border-r border-white/10 py-2.5 text-[8.5px]">{gbp(totalChargeable)}</div>
          <div className="py-2.5 text-[8.5px] font-semibold">6/6 published</div>
        </div>
      </div>
    </div>
  );
}

export function RotaMockup({ label }: { label: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.55);
  const [height, setHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    const box = boxRef.current;
    const inner = innerRef.current;
    if (!box || !inner) return;
    const update = () => {
      const s = box.clientWidth / DESIGN_WIDTH;
      setScale(s);
      setHeight(inner.offsetHeight * s);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(box);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={boxRef}
      role="img"
      aria-label={label}
      className="relative w-full select-none overflow-hidden"
      style={{ height }}
    >
      <div ref={innerRef} aria-hidden className="origin-top-left" style={{ transform: `scale(${scale})`, width: DESIGN_WIDTH }}>
        <RotaScreen />
      </div>
    </div>
  );
}
