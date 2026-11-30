import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AMI_135 } from './constants';
import { financeCheck } from './finance';
import { fireAccess } from './fire';
import { OPTIONS, OPTION_BY_ID, optionsForLot } from './options';
import { coverageCap, lotSize, siteCheck, unsupportedReason } from './site';
import type { Parcel } from './types';

const parcels: Record<string, Parcel> = JSON.parse(
  readFileSync(resolve(__dirname, '../../public/data/parcels.json'), 'utf8'),
);
const byAddress = (a: string) => Object.values(parcels).find((p) => p.address?.toLowerCase() === a.toLowerCase())!;

describe('lot size bands (Guidebook / Miro Z-22)', () => {
  it('classifies by street width', () => {
    const p = (w: number) => ({ lotWidth: w }) as Parcel;
    expect(lotSize(p(39.9))).toBe('small');
    expect(lotSize(p(40))).toBe('medium');
    expect(lotSize(p(59.9))).toBe('medium');
    expect(lotSize(p(60))).toBe('large');
  });
  it('rear extension is one option, not two (merged Guidebook small and medium designs)', () => {
    expect(OPTIONS.filter((o) => o.id.startsWith('rear'))).toHaveLength(1);
    expect(OPTION_BY_ID.rear.guidebookPages).toEqual([55, 87]);
  });
  it('every ADU type is tested on every lot size (no size-based limits)', () => {
    for (const size of ['small', 'medium', 'large'] as const) {
      expect(optionsForLot(size).map((o) => o.id)).toEqual(OPTIONS.map((o) => o.id));
    }
    expect(OPTIONS).toHaveLength(10);
  });
});

describe('coverage cap (Article 60 Table 6)', () => {
  it('uses 60% below 5,000 sf and 50% at or above', () => {
    expect(coverageCap(4999)).toBe(60);
    expect(coverageCap(5000)).toBe(50);
  });
});

describe('site check on the spreadsheet test parcels', () => {
  it('733-735 Cummins Hwy (R2, two-family) passes using footprint coverage', () => {
    const p = byAddress('733-735 Cummins Hw');
    expect(p.zoning).toBe('R2');
    expect(unsupportedReason(p)).toBeNull();
    const s = siteCheck(p, {});
    expect(s.eligible).toBe(true);
    expect(lotSize(p)).toBe('medium');
  });
  it('99 Lorna Rd is a large corner lot', () => {
    const p = byAddress('99 Lorna Rd');
    expect(lotSize(p)).toBe('large');
    expect(p.corner).toBe(true);
  });
  it('23 Newcroft Ci is irregular → tool stops', () => {
    const p = byAddress('23 Newcroft Ci');
    expect(unsupportedReason(p)).toBe('irregular');
  });
  it('R1 three-family cannot add an ADU (max 3 incl. ADUs)', () => {
    const p = Object.values(parcels).find((x) => x.zoning === 'R1' && x.units === 3 && !unsupportedReason(x))!;
    const s = siteCheck(p, {});
    expect(s.failures.some((f) => f.rule.startsWith('Room for one more home'))).toBe(true);
  });
  it('owner not living there is flagged but not a site failure', () => {
    const p = byAddress('98 Orlando St');
    const s = siteCheck(p, { ownerOccupies: 'no' });
    expect(s.ownerOccupancyIssue).toBe(true);
  });
});

describe('fire access (City fire-safety guidance)', () => {
  it('door within 50 ft and walls within 150 ft → no sprinklers', () => {
    expect(fireAccess({ doorFt: 40, farWallFt: 100, behind: false, frontage20: true, sprinklered: false, detached: true }).outcome).toBe('ok');
  });
  it('door 95 ft → sprinklers', () => {
    expect(fireAccess({ doorFt: 95, farWallFt: 120, behind: true, frontage20: true, sprinklered: false, detached: true }).outcome).toBe('sprinkler');
  });
  it('behind house without 20 ft frontage, attached → needs throughway', () => {
    expect(fireAccess({ doorFt: 70, farWallFt: 90, behind: true, frontage20: false, sprinklered: false, detached: false }).outcome).toBe('fail');
    expect(fireAccess({ doorFt: 70, farWallFt: 90, behind: true, frontage20: false, sprinklered: false, detached: false, interiorThroughway: true }).outcome).toBe('interior');
  });
  it('beyond 150 ft door → fail', () => {
    expect(fireAccess({ doorFt: 170, farWallFt: 200, behind: false, frontage20: true, sprinklered: true, detached: true }).outcome).toBe('fail');
  });
});

describe('options', () => {
  const p = byAddress('98 Orlando St');
  it('every option evaluates on a real parcel with and without answers', () => {
    for (const o of OPTIONS) {
      const empty = o.evaluate(p, {}, {});
      expect(empty.summary.length).toBeGreaterThan(10);
      const answers = Object.fromEntries(o.questions.map((q) => [q.id, q.choices[0].value]));
      const full = o.evaluate(p, { sprinklered: 'no', hasGarage: 'yes', hasAttic: 'yes', hasBasement: 'yes' }, answers);
      expect(['possible', 'info', 'closer', 'notsupported', 'unavailable']).toContain(full.status);
      expect(o.preliminary(p, {}).text.length).toBeGreaterThan(5);
    }
  });
  it('rear extension: too deep → not supported; shorter → possible/closer', () => {
    const rear = OPTION_BY_ID.rear;
    const ok = rear.evaluate(p, {}, { depth: '30', storiesWanted: '1', throughway: 'yes' }); // 62 − 30 = 32 ≥ 20
    expect(ok.status).toBe('possible');
    // Without 20 ft side frontage or an interior throughway, fire access needs a closer look.
    expect(rear.evaluate(p, {}, { depth: '30', storiesWanted: '1', throughway: 'no' }).status).toBe('closer');
    const tooDeep = rear.evaluate({ ...p, rearYard: 40 }, {}, { depth: '25', storiesWanted: '1' });
    expect(tooDeep.status).toBe('notsupported');
  });
  it('split unit: shared kitchen → not supported', () => {
    expect(OPTION_BY_ID.split.evaluate(p, {}, { fitsInside: 'yes', selfContained: 'no' }).status).toBe('notsupported');
    expect(OPTION_BY_ID.split.evaluate(p, {}, { fitsInside: 'yes', selfContained: 'yes', entrance: 'own' }).status).toBe('possible');
  });
  it('front yard: depth must leave 5 ft open at the lot line (front setback − 5 ft)', () => {
    const front = OPTION_BY_ID.front;
    const house = { ...p, frontYard: 20, corner: false };
    // 20 ft setback → up to 15 ft forward.
    expect(front.evaluate(house, {}, { depth: '10', obstacles: 'no' }).status).toBe('possible');
    expect(front.evaluate(house, {}, { depth: '20', obstacles: 'no' }).status).toBe('notsupported');
    // Depth not chosen yet → info, showing the room available.
    expect(front.evaluate(house, {}, {}).status).toBe('info');
    expect(front.evaluate(house, {}, {}).metrics.find((m) => m.label === 'Room to build forward')?.value).toBe('Up to 15 ft');
    // Front setback of exactly 5 ft leaves no room.
    expect(front.evaluate({ ...house, frontYard: 5 }, {}, { depth: '5', obstacles: 'no' }).status).toBe('notsupported');
    // Trees/utilities or a corner lot still need a closer look.
    expect(front.evaluate(house, {}, { depth: '10', obstacles: 'yes' }).status).toBe('closer');
    expect(front.evaluate({ ...house, corner: true }, {}, { depth: '10', obstacles: 'no' }).status).toBe('closer');
  });
  it('add a floor: the added floor is compared with the existing building height', () => {
    const floor = OPTION_BY_ID.floor;
    const twoStory = { ...p, units: 1, stories: 2, houseHeight: 24, livingArea: 2000 };
    const ok = { confirmStories: 'yes', heightKnown: 'records', bedrooms: '1' };
    // 2 stories, 24 ft → one floor ≈ 12 ft, after ≈ 36 ft; 600 sq ft home fits the size limit.
    expect(floor.evaluate(twoStory, {}, ok).status).toBe('possible');
    // A 3-bedroom home (1,100 sq ft) is over 75% of a 1,000 sq ft principal unit (750 sq ft).
    expect(floor.evaluate({ ...twoStory, livingArea: 1000 }, {}, { ...ok, bedrooms: '3' }).status).toBe('notsupported');
    // Height after adding a floor above 40 ft → not supported.
    expect(floor.evaluate({ ...twoStory, houseHeight: 30 }, {}, ok).status).toBe('notsupported');
    // Unknown height → info, not a guess.
    expect(floor.evaluate({ ...twoStory, houseHeight: null }, {}, ok).status).toBe('info');
  });
  it('add a floor on a 3-story house is not supported', () => {
    expect(OPTION_BY_ID.floor.evaluate({ ...p, stories: 3 }, {}, {}).status).toBe('notsupported');
  });
  it('basement ceiling under 7 ft 6 in → not supported', () => {
    expect(OPTION_BY_ID.basement.evaluate(p, {}, { condition: 'unfinished', ceiling: 'low' }).status).toBe('notsupported');
  });
});

describe('finance (ADU Financial Assistance Program)', () => {
  it('uses the 135% AMI table', () => {
    expect(financeCheck({ ownerOccupies: 'yes', billsCurrent: 'yes', householdSize: 3, income: AMI_135[3], assetsUnder100k: 'yes' }).status).toBe('possible');
    expect(financeCheck({ ownerOccupies: 'yes', billsCurrent: 'yes', householdSize: 3, income: AMI_135[3] + 1, assetsUnder100k: 'yes' }).status).toBe('notsupported');
  });
  it('flags the 1:1 match between 120% and 135% AMI', () => {
    expect(financeCheck({ ownerOccupies: 'yes', billsCurrent: 'yes', householdSize: 1, income: 150000, assetsUnder100k: 'yes' }).matchRequired).toBe(true);
  });
  it('not owner-occupied → ineligible', () => {
    expect(financeCheck({ ownerOccupies: 'no' }).status).toBe('notsupported');
  });
});

describe('dataset sanity', () => {
  it('has the expected number of supported parcels', () => {
    const supported = Object.values(parcels).filter((p) => !unsupportedReason(p));
    expect(supported.length).toBeGreaterThan(1500);
    const eligible = supported.filter((p) => siteCheck(p, {}).eligible);
    expect(eligible.length).toBeGreaterThan(1000);
  });
});

describe('verdicts: sprinklers alone, rear width, and driveway consistency', () => {
  it('backyard ADU needing only sprinklers is a closer look, not possible', () => {
    const p = byAddress('50 Astoria St');
    const r = OPTION_BY_ID.backyard.evaluate(p, {}, { people: '2', behind: 'yes' });
    expect(r.reasons.some((x) => x.kind === 'issue')).toBe(true);
    expect(r.status).toBe('closer');
  });
  it('rear addition is as wide as the house (no 24 ft cap)', () => {
    const p = { ...byAddress('98 Orlando St'), houseWidth: 34 } as Parcel;
    expect(OPTION_BY_ID.rear.evaluate(p, {}, { depth: '10', storiesWanted: '1' }).plan?.aduWidth).toBe(34);
  });
  it('side card and Explore page use the same driveway rule', () => {
    const p = Object.values(parcels).find((x) => x.sideYardMax != null && x.sideYardMax >= 10 && x.sideYardMax < 17 && !unsupportedReason(x))!;
    const side = OPTION_BY_ID.side;
    // Card: needs a driveway answer when the yard works only without one.
    expect(side.preliminary(p, {}).status).toBe('info');
    // Explore: unanswered driveway asks; answering it gives the matching result.
    expect(side.evaluate(p, {}, {}).status).toBe('info');
    expect(side.evaluate(p, {}, { driveway: 'no' }).status).not.toBe('info');
    expect(side.evaluate(p, {}, { driveway: 'yes' }).status).toBe('notsupported');
  });
  it('side card says possible only when the yard works even with a driveway', () => {
    const p = Object.values(parcels).find((x) => x.sideYardMax != null && x.sideYardMax >= 17 && !unsupportedReason(x))!;
    expect(OPTION_BY_ID.side.preliminary(p, {}).status).toBe('possible');
    expect(OPTION_BY_ID.side.evaluate(p, {}, {}).status).not.toBe('info');
  });
});
