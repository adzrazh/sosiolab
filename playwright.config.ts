import { defineConfig } from '@playwright/test';
import { config } from 'dotenv';
config({quiet:true});
export default defineConfig({
  testDir:'tests/e2e', fullyParallel:false, workers:1, retries:0,
  reporter:'list', timeout:30000,
  use:{baseURL:'http://127.0.0.1:4312',headless:true,trace:'off'},
  globalTeardown:'./tests/e2e-teardown.ts',
  webServer:{command:'tsx tests/e2e-server.ts',url:'http://127.0.0.1:4312/health',reuseExistingServer:false,timeout:30000},
});
