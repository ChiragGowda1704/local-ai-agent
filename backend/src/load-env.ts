// main.ts imports this FIRST, so every other module already sees the variables.
// Reads backend/.env by default, or the file named in ENV_FILE (for example ENV_FILE=.env.cloud).
try {
  process.loadEnvFile(process.env.ENV_FILE ?? '.env');
} catch (err) {
  if (process.env.ENV_FILE) throw err; // you asked for a specific file, so tell me if it is missing
}

export {};
