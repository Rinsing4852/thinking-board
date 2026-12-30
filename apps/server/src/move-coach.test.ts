import {expect,it,vi} from 'vitest';
import {Chess} from 'chess.js';
import {coach,moveClues,reviewClues} from './move-coach.js';

const fen=new Chess().fen();
it('explains legal moves offline and rejects illegal ones',async()=>{
 const send=vi.fn();
 expect((await coach(fen,'e2e4',false,'local','ollama',send)).facts.join(' ')).toContain('d5');
 expect(()=>moveClues(fen,'e2e5')).toThrow();
 await coach(fen,'e2e4',true,'local','example.com',send);
 expect(send).not.toHaveBeenCalled();
});
it('accepts only an existing clue index and never returns generated prose',async()=>{
 const send=vi.fn().mockResolvedValueOnce(Response.json({response:'{"index":1}'})).mockResolvedValueOnce(Response.json({response:'invented move'})).mockRejectedValue(new Error());
 const clue=moveClues(fen,'e2e4');
 const ask=()=>coach(fen,'e2e4',true,'local','ollama',send);
 const selected=await ask();
 expect(selected.selected).toBe(true);
 expect(selected.facts[0]).toBe(clue.facts[1]);
 expect(send.mock.calls[0]![1].body).not.toContain(fen);
 expect((await ask()).facts).toEqual(clue.facts);
 expect((await ask()).selected).toBe(false);
});
it('connects the vacated g4 square to a queen capture only on the matching prior board',()=>{
 const board=new Chess('r4r2/3q1pbk/2n3pp/p2pp3/Pp1P2P1/1B2B1NQ/1P3P1P/5RK1 w - - 0 28');
 const prior={fen:board.fen(),uci:'g4g5'};
 board.move('g5');
 const result=reviewClues(board.fen(),'d7h3','e5d4',prior);
 expect(result.facts[0]).toContain('through g4');
 expect(result.facts[0]).toContain('queen on h3');
});
it('contrasts an immediate mate with a safe reply',()=>{
 const board=new Chess();board.move('f3');board.move('e5');
 expect(reviewClues(board.fen(),'e2e4','g2g4').facts[0]).toContain('Qh4#');
});
