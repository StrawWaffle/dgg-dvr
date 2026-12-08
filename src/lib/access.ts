// Who may search what was said across every stream (the overview's SAID ON STREAM). Off for everyone
// for now (owner, 8 Dec): the overview's box searches chapters and titles only. Later a sign-in
// with destiny.gg turns it on for the people the owner lets in. The player's own SAID tab (one
// stream's transcript) isn't affected.
let said = false;

/** Whether this visitor gets the transcript search across streams. */
export const saidSearch = (): boolean => said;
