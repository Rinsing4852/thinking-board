import {it,expect} from 'vitest';
import {Chess} from 'chess.js';
import {auditPuzzle} from '../../../../scripts/audit-puzzle-sample.js';

it('checks the puzzle after the setup move and rejects duplicates and false mate tags',()=>{
  const board=new Chess();
  board.move('f3');board.move('e5');
  const row='sample,'+board.fen()+',g2g4 d8h4,950,50,90,32,mateIn1,https://lichess.org/12345678,';
  const seen=new Set<string>();
  expect(auditPuzzle(row.replace('d8h4','d8e7'),seen)).toBe('invalid');
  expect(auditPuzzle(row,seen)).toMatchObject({side:'black',rating:950});
  expect(auditPuzzle(row.replace('sample','newid'),seen)).toBe('duplicate');
});
