'use strict';

const Homey = require('homey');
const { HelloFreshApi } = require('../../lib/HelloFreshApi');

class FreshBoxDriver extends Homey.Driver {

  async onInit() {
    const cond = (id, fn) => this.homey.flow.getConditionCard(id).registerRunListener(fn);
    const act = (id, fn) => this.homey.flow.getActionCard(id).registerRunListener(fn);
    const trig = (id, fn) => this.homey.flow.getDeviceTriggerCard(id).registerRunListener(fn);

    // Triggers met een eigen getal: alleen afgaan bij het gekozen aantal
    trig('slot_starts_in', ({ minutes }, state) => Number(minutes) === state.minutes);
    trig('menu_closes_in', ({ hours }, state) => Number(hours) === state.hours);
    trig('arrives_in', ({ minutes }, state) => Number(minutes) === state.minutes);
    trig('menu_today_at', ({ time }, state) => time === state.time);

    // Voorwaarden
    cond('is_delivery_day', ({ device }) => device.isDeliveryDay());
    cond('is_week_skipped', ({ device, which }) => device.isWeekSkipped(which));
    cond('within_slot', ({ device }) => device.isWithinSlot());
    cond('delivery_within', ({ device, days }) => device.deliveryWithin(Number(days)));
    cond('box_outside', ({ device }) => device.isBoxOutside());
    cond('delivered_today', ({ device }) => device.isDeliveredToday());
    cond('cook_timer_running', ({ device }) => device.isCookTimerRunning());

    // Acties
    act('refresh', ({ device }) => device.poll(true));
    act('set_status', ({ device, status }) => device.setLiveState(status, 'flow'));
    act('box_inside', ({ device }) => device.boxInside());
    act('recipes_text', ({ device, which }) => device.recipesText(which));
    act('pantry_to_bring', ({ device, which }) => device.pantryToBring(which, 'flow'));
    act('cook_timer_start', ({ device, minutes }) => device.startCookTimer({ minutes, recipe: '', step: 0 }));
    act('cook_timer_stop', ({ device }) => device.stopCookTimer());

    this.log('FreshBox-driver gestart');
  }

  /** Gedeeld door koppelen en herstellen: inloggen met e-mailadres en wachtwoord */
  _loginHandlers(session, onDone) {
    // Inloggen met e-mailadres en wachtwoord
    session.setHandler('password_login', async ({ email, password, country }) => {
      const mail = String(email || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new Error(this.homey.__('pair.bad_email'));
      if (!password) throw new Error(this.homey.__('pair.no_password'));
      const pwApi = new HelloFreshApi({ country, log: this.log.bind(this) });
      const tokens = await pwApi.loginPassword(mail, password);
      let info = {};
      try { info = await pwApi.getCustomerInfo() || {}; } catch (err) { this.error('Klantgegevens ophalen mislukt', err.message); }
      return onDone({ tokens, info, pending: { email: mail, country: pwApi.country, password } });
    });

    // Inloggen dat de telefoon zelf deed (echte browserverbinding); Homey krijgt alleen de sleutels
    session.setHandler('tokens_login', async ({ accessToken, refreshToken, email, password, country }) => {
      if (!accessToken) throw new Error('Geen inlogsleutel ontvangen');
      const tApi = new HelloFreshApi({ country, accessToken, refreshToken, email, password, log: this.log.bind(this) });
      let info = {};
      try {
        info = await tApi.getCustomerInfo() || {};
      } catch (err) {
        this.error('Klantgegevens ophalen na browser-inloggen mislukt', err.detail || err.message);
        this.homey.settings.set('browserLogin', { at: new Date().toISOString(), result: 'ingelogd via telefoon, maar ophalen vanaf Homey mislukt', detail: err.detail || err.message });
        throw new Error(`Inloggen lukte, maar HelloFresh laat Homey geen gegevens ophalen: ${err.message}`);
      }
      this.homey.settings.set('browserLogin', { at: new Date().toISOString(), result: 'gelukt via de telefoon' });
      return onDone({
        tokens: { accessToken: tApi.accessToken, refreshToken: tApi.refreshToken },
        info,
        pending: { email: String(email || '').trim(), country: tApi.country, password },
      });
    });

    // Wat de telefoon probeerde, voor "Gegevens ophalen"
    session.setHandler('browser_log', async (log) => {
      this.homey.settings.set('browserLogin', { at: new Date().toISOString(), result: 'niet gelukt via de telefoon', log });
      return true;
    });
  }

  async onPair(session) {
    let found = null;

    this._loginHandlers(session, async ({ tokens, info, pending }) => {
      const id = String(info.uuid || info.id || pending.email || Date.now()).toLowerCase();
      found = {
        name: 'HelloFresh',
        data: { id },
        store: {
          country: pending.country,
          email: pending.email,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          password: pending.password || null,
        },
      };
      return 'pair';
    });

    session.setHandler('list_devices', async () => {
      if (!found) throw new Error(this.homey.__('pair.start_first'));
      return [found];
    });
  }

  async onRepair(session, device) {
    this._loginHandlers(session, async ({ tokens, pending }) => {
      await device.updateLogin({ ...tokens, country: pending.country, email: pending.email, password: pending.password || null });
      return 'repair';
    });
  }

}

module.exports = FreshBoxDriver;
