import express from 'express';
import { subscribe } from './services/eventBus.js';

export const sseRouter = express.Router();

function openStream(res, topic) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`: connected to ${topic}\n\n`);
  subscribe(topic, res);
}

// Live call events (transcript / tool / answer / red_flag / escalation / end)
sseRouter.get('/api/calls/:id/events', (req, res) => {
  openStream(res, `call:${req.params.id}`);
});

// Batch progress events (batch_started / batch_row / batch_progress / batch_done)
sseRouter.get('/api/batches/:id/events', (req, res) => {
  openStream(res, `batch:${req.params.id}`);
});
