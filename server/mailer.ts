export interface Mailer {
  send(address: string, code: string): void;
}

const LOG_PREFIX = '[mail] 開發用途，未實際寄送';

export function createLogMailer(log: (line: string) => void = (line) => console.log(line)): Mailer {
  return {
    send(address, code) {
      log(`${LOG_PREFIX}：給 ${address} 的驗證碼是 ${code}`);
    },
  };
}

export function readMailer(environment: Record<string, string | undefined>): Mailer {
  const transport = environment['MAIL_TRANSPORT']?.trim();
  if (transport === undefined || transport.length === 0 || transport === 'log') {
    return createLogMailer();
  }
  throw new Error(
    `還沒有正式的信件傳輸實作，MAIL_TRANSPORT=${transport} 無法啟動。`
    + '現有的實作只把驗證碼寫進 stdout，見 docs/ROADMAP.md 第 3 節。',
  );
}
