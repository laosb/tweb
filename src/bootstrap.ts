import blah, {blahStartupErrors, setBlahConfig} from '@config/blah';

async function bootstrap() {
  let refresh: ((slot: number) => Promise<void>) | undefined;
  if(blah?.discovery) {
    const {refreshDC} = await import('@lib/blah/discovery');
    refresh = async(slot) => {
      try {
        const config = await refreshDC(slot);
        if(config) setBlahConfig(slot, config);
      } catch(error) {
        blahStartupErrors.set(slot, error instanceof Error ? error.message : String(error));
      }
    };
    await Promise.all([1, 2, 3, 4].map((slot) => refresh!(slot)));
  }
  await import('@/index');
  // The worker followed a DC re-key in place (a proof failed on the DC's former ID).
  const follow = refresh;
  if(follow) (await import('@lib/rootScope')).default.addEventListener('blah_home_followed', (slot) => void follow(slot));
}

void bootstrap();
