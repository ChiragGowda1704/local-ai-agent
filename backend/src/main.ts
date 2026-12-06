import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  // Load backend/.env if it exists (for TAVILY_API_KEY and friends)
  try {
    process.loadEnvFile();
  } catch {
    /* no .env file, that's fine */
  }

  const app = await NestFactory.create(AppModule);
  app.enableCors();
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001);
}
bootstrap();
