// Goes with every --test-force-exit: that flag exits while a full stdout pipe still has results queued, and the run
// then passes without them (SW-1742). --require, not --import, so `node --test` loads it too, not only its files.
process.stdout._handle?.setBlocking?.(true);
