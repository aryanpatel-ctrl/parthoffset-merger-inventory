import { describe, expect, it } from 'vitest';
import { Move } from '../../src/data-move/context';
import { Doc, Source } from '../../src/data-move/core';
import { paperTypeLinks, paperTypeLinksPlan } from '../../src/data-move/steps/order-masters';
import { planMove } from '../../src/data-move/run';
import { TEST_CONFIG } from './config';

/** Owner 2026-11-30: a moved paper item takes the one active paper type named as its quality */
const TARGET = { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null };
const sourceOf = (collections: Record<string, Doc[]>) => new Source('x', new Map(Object.entries(collections)));
const moveOf = (collections: Record<string, Doc[]>) => new Move(sourceOf(collections), TEST_CONFIG, TARGET);

const fbb = { _id: '6ae33a168421af3055df6a01', name: 'FBB', status: 1 };
const artCard = { _id: '6ae33a168421af3055df6a02', name: 'Art Card', status: 1 };
const duplex = { _id: '6ae33a168421af3055df6a03', name: 'Duplex', status: 0 };
const kraftA = { _id: '6ae33a168421af3055df6a04', name: 'Kraft', status: 1 };
const kraftB = { _id: '6ae33a168421af3055df6a05', name: 'KRAFT ', status: 1 };
const paper = (id: string, quality: string) => ({ _id: id, quality, gsm: 300, stockUom: 'Sheets', status: 1 });

describe('data move: paper items get their Paper Type from their quality', () => {
  const papers = [
    paper('6ae33a168421af3055df6b01', 'fbb'),
    paper('6ae33a168421af3055df6b02', 'ArtCard'),
    paper('6ae33a168421af3055df6b03', 'Duplex'),
    paper('6ae33a168421af3055df6b04', 'Kraft'),
    paper('6ae33a168421af3055df6b05', 'Maplitho'),
  ];

  it('links on one active match (case and spaces aside); none or several: blank, one report line per quality', () => {
    const m = moveOf({ papertypes: [fbb, artCard, duplex, kraftA, kraftB], paper: papers });
    m.madePapers.set('fbb|250', { id: '22222222-2222-4222-8222-222222222222', name: 'FBB - 250 GSM', attributes: { quality: 'F B B', gsm: 250 }, usedBy: [] });
    const { links, notes } = paperTypeLinks(m);
    expect(links).toEqual([
      { itemId: m.id('paper', papers[0]._id), paperTypeId: m.id('papertypes', fbb._id) },
      { itemId: m.id('paper', papers[1]._id), paperTypeId: m.id('papertypes', artCard._id) },
      { itemId: '22222222-2222-4222-8222-222222222222', paperTypeId: m.id('papertypes', fbb._id) },
    ]);
    expect(notes).toEqual([
      'Paper items of quality "Duplex" (1): no active paper type of that name: Paper Type left blank (set it on Master › Paper)',
      'Paper items of quality "Kraft" (1): several active paper types of that name: Paper Type left blank (set it on Master › Paper)',
      'Paper items of quality "Maplitho" (1): no active paper type of that name: Paper Type left blank (set it on Master › Paper)',
    ]);
    const plan = paperTypeLinksPlan(m);
    expect(plan?.ops.map((o) => o.kind)).toEqual(['run']);
    expect(plan?.summary).toContain('3 paper items linked to the paper type of their quality');
  });

  it('is written right after the paper types, which come after the items', () => {
    const { plans } = planMove(sourceOf({ papertypes: [fbb], paper: [papers[0]] }), TEST_CONFIG, TARGET);
    const types = plans.map((p) => p.type);
    expect(types.indexOf('paper_item_types')).toBe(types.indexOf('order-masters') + 1);
    expect(types.indexOf('items')).toBeLessThan(types.indexOf('order-masters'));
  });

  it('is not planned when the paper types are not written this run', () => {
    const { plans } = planMove(sourceOf({ papertypes: [fbb], paper: [papers[0]] }), TEST_CONFIG, TARGET, ['items']);
    expect(plans.map((p) => p.type)).not.toContain('paper_item_types');
  });
});
