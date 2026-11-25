// The Windows app owns the loopback service even if it is killed unexpectedly.
process.on('disconnect', () => process.exit(0));
void import('./server.js');
