import PdfPrinter from 'pdfmake';
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { day } from '../common/dates.js';
import type { Meeting, MeetingInvitee } from '../generated/prisma/client.js';
import type { MinutesDto } from './dto/minutes.dto.js';
import { quorumNeeded } from './meeting-rules.js';
import type { Resolution } from './minutes-rules.js';

export type MinutesReport = {
  minutes: MinutesDto;
  meeting: Pick<Meeting, 'title' | 'type' | 'date' | 'time' | 'endTime' | 'timeZone' | 'venue' | 'onlineLink' | 'agenda' | 'chairperson' | 'minuteTaker' | 'present' | 'quorumRule' | 'quorum'> & {
    invitees: Pick<MeetingInvitee, 'name' | 'response' | 'reason'>[];
  };
  cooperative: string;
};

const MAROON = '#7a1f2b';
const KHAKI = '#e9e1c8';
const SIDE = 50;
const DASH = '—';

/** "2015-12-29" → "29/12/2015". */
const dmy = (value: string) => value.slice(0, 10).split('-').reverse().join('/');
const clock = (instant: string, timeZone: string) =>
  instant ? new Date(instant).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone }) : '';

const head = (...titles: string[]): TableCell[] => titles.map((text) => ({ text, bold: true, fillColor: KHAKI }));
const section = (text: string): Content => ({ text: text.toUpperCase(), bold: true, margin: [0, 14, 0, 6] });
const none = (text: string): Content => ({ text, italics: true });

/** A table with its heading repeated on every page; a sentence when there is nothing in it. */
const table = (widths: (string | number)[], heading: string[], rows: TableCell[][], empty: string): Content =>
  rows.length ? { table: { headerRows: 1, widths, body: [head(...heading), ...rows] }, layout: 'lines' } : none(empty);

/** The summary written before the discussion had one part per agenda item keeps its headings. */
const discussionOf = (minutes: MinutesDto, agenda: string[]) => {
  const said = new Map(minutes.agendaDiscussions.map(({ item, summary }) => [item, summary]));
  return agenda.map((item, index): TableCell[] => [String(index + 1), item, said.get(item) || DASH]);
};

const votesOf = ({ votes }: Resolution) => (votes ? `${votes.for} for, ${votes.against} against, ${votes.abstain} abstained` : DASH);

/** The minutes as a report in tables, the same parts as the download of the Minutes page. */
export function minutesDefinition({ minutes, meeting, cooperative }: MinutesReport): TDocumentDefinitions {
  const date = dmy(day(meeting.date));
  const title = `Minutes of the ${meeting.type}, ${date}`;
  const present = new Set(meeting.present);
  const apologies = [
    ...meeting.invitees.filter((invitee) => invitee.response === 'Declined' && !present.has(invitee.name)).map(({ name, reason }) => ({ name, reason })),
    ...minutes.apologies.filter(({ name }) => !present.has(name)),
  ].filter((entry, index, all) => all.findIndex(({ name }) => name === entry.name) === index);
  const excused = new Set(apologies.map(({ name }) => name));
  const absent = meeting.invitees.map(({ name }) => name).filter((name) => !present.has(name) && !excused.has(name));
  const start = clock(minutes.startedAt, meeting.timeZone) || meeting.time;
  const end = clock(minutes.endedAt, meeting.timeZone) || meeting.endTime;
  const secretary = meeting.minuteTaker || minutes.takenBy;
  const needed = quorumNeeded(meeting.quorumRule, meeting.invitees.length);

  const facts: [string, string][] = [
    ['Meeting', meeting.title],
    ['Reference', minutes.reference],
    ['Date and time', `${date}, ${start}${end ? ` to ${end}` : ''}`],
    ['Venue', [meeting.venue, meeting.onlineLink].filter(Boolean).join(' · ')],
    ['Chairperson', meeting.chairperson],
    ['Minutes taken by', secretary],
    ['Quorum', `${meeting.quorum} (${present.size} present of ${meeting.invitees.length} invited, ${needed} needed)`],
  ];

  return {
    pageSize: 'A4',
    pageMargins: [SIDE, 70, SIDE, 50],
    defaultStyle: { font: 'Times', fontSize: 11, lineHeight: 1.15 },
    info: { title, subject: cooperative, creator: 'DCS' },
    header: {
      margin: [SIDE, 24, SIDE, 0],
      stack: [
        { text: cooperative, bold: true, color: MAROON, fontSize: 13 },
        { canvas: [{ type: 'line', x1: 0, y1: 6, x2: 595 - 2 * SIDE, y2: 6, lineWidth: 1.4, lineColor: MAROON }] },
      ],
    },
    footer: (page, pages) => ({
      margin: [SIDE, 12, SIDE, 0],
      fontSize: 9,
      italics: true,
      columns: [{ text: title }, { text: `Page ${page} of ${pages}`, alignment: 'right' }],
    }),
    content: [
      { text: title.toUpperCase(), bold: true, alignment: 'center', decoration: 'underline', margin: [0, 0, 0, 12] },
      {
        table: { widths: [110, '*'], body: facts.filter(([, value]) => value).map(([name, value]) => [{ text: name, bold: true }, value]) },
        layout: 'lines',
      },

      section('I. Attendance'),
      table(
        [24, '*', '*', 90],
        ['No', 'Present', 'Designation', 'Position'],
        meeting.present.map((name, index) => [
          String(index + 1),
          name,
          minutes.attendees.find((person) => person.name === name)?.designation || DASH,
          name === meeting.chairperson ? 'Chairperson' : name === secretary ? 'Secretary' : 'Member',
        ]),
        'No attendance recorded.',
      ),
      ...(apologies.length
        ? [{ margin: [0, 8, 0, 0], stack: [table(['*', '*'], ['Apologies', 'Reason'], apologies.map(({ name, reason }) => [name, reason || DASH]), '')] } as Content]
        : []),
      ...(absent.length ? [{ text: [{ text: 'Absent: ', bold: true }, absent.join(', ')], margin: [0, 8, 0, 0] } as Content] : []),

      section('II. Agenda and discussion'),
      ...(minutes.openingRemarks ? [{ text: [{ text: 'Opening remarks: ', bold: true }, minutes.openingRemarks], margin: [0, 0, 0, 8] } as Content] : []),
      table([24, '35%', '*'], ['No', 'Agenda item', 'Discussion'], discussionOf(minutes, meeting.agenda), 'No agenda recorded.'),
      ...(minutes.summary ? [{ text: minutes.summary, margin: [0, 8, 0, 0], alignment: 'justify' } as Content] : []),

      section('III. Resolutions'),
      table(
        [24, '*', 60, 110],
        ['No', 'Resolution', 'Decision', 'Votes'],
        minutes.resolutionDetails.map((entry, index) => [
          String(index + 1),
          entry.agendaItem ? { stack: [entry.text, { text: entry.agendaItem, italics: true, fontSize: 9 }] } : entry.text,
          entry.decision,
          votesOf(entry),
        ]),
        'No resolution recorded.',
      ),

      section('IV. Follow-up actions'),
      table(
        ['*', 110, 80, 65],
        ['Task', 'Responsible', 'Due', 'Status'],
        minutes.actionItems.map((item) => [item.task, item.owner, `${item.urgent ? 'Urgent · ' : ''}${dmy(item.due)}`, item.status]),
        'No follow-up action recorded.',
      ),

      {
        unbreakable: true,
        margin: [0, 24, 0, 0],
        stack: [
          { text: `Taken by ${minutes.takenBy}.` },
          ...(minutes.validatedBy ? [{ text: `Validated by ${minutes.validatedBy} on ${dmy(minutes.validatedAt)}.` }] : []),
        ],
      },
    ],
  };
}

/** The standard Times font, built into every PDF reader; it prints the accents of Kinyarwanda and French names. */
const FONTS = { Times: { normal: 'Times-Roman', bold: 'Times-Bold', italics: 'Times-Italic', bolditalics: 'Times-BoldItalic' } };
const LAYOUTS = {
  lines: {
    hLineWidth: () => 0.6,
    vLineWidth: () => 0.6,
    paddingLeft: () => 5,
    paddingRight: () => 5,
    paddingTop: () => 3,
    paddingBottom: () => 3,
  },
};

export function minutesPdf(report: MinutesReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PdfPrinter(FONTS).createPdfKitDocument(minutesDefinition(report), { tableLayouts: LAYOUTS });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.end();
  });
}
