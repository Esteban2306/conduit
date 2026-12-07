import { OpsAlertService } from 'src/channels/whatsapp/alerts/OpsAlert.service';

function build(emails: string[], hooks = 0) {
  const webhooks = { dispatchSystem: jest.fn(() => Promise.resolve(hooks)) };
  const orchestrator = { dispatch: jest.fn(() => Promise.resolve()) };
  const service = new OpsAlertService(
    { get: () => emails } as never,
    webhooks as never,
    orchestrator as never,
  );
  return { service, webhooks, orchestrator };
}

describe('OpsAlertService: aviso de prueba', () => {
  it('usa los mismos canales que una caída y dice por cuántos salió', async () => {
    const { service, orchestrator } = build(['a@x.test', 'b@x.test'], 1);
    await expect(service.sendTest('t1', 'hola')).resolves.toEqual({
      webhooks: 1,
      emails: 2,
    });
    expect(orchestrator.dispatch).toHaveBeenCalledTimes(2);
  });

  it('sin ningún canal lo informa con ceros', async () => {
    const { service } = build([]);
    await expect(service.sendTest('t1', 'hola')).resolves.toEqual({
      webhooks: 0,
      emails: 0,
    });
  });
});
