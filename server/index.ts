import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 4000);

const httpServer = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (socket) => {
  console.log(`[ws] 已接受 1 條連線，目前 ${wss.clients.size} 條`);
  socket.once('close', () => {
    console.log(`[ws] 連線關閉，目前 ${wss.clients.size} 條`);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[ws] 即時伺服器於 http://127.0.0.1:${PORT}（path=/ws）`);
});
