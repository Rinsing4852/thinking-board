import {expect,it,vi} from 'vitest';
import {Chess} from 'chess.js';
import {coach,moveClues} from './move-coach.js';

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
