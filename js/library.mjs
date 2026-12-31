// The functions of the library, without `emperor_` in their names. Who loads it, by a foreign call or as a part of the same program, sets them.
export let c = null
export const use = functions => { c = functions }
