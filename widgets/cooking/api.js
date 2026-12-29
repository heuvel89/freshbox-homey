'use strict';

function box(homey, id) {
  const device = homey.app.getBox(id);
  if (!device) throw new Error('Nog geen HelloFresh-account gekoppeld');
  return device;
}

module.exports = {
  async getData({ homey, query }) {
    const device = homey.app.getBox(query && query.id);
    if (!device) return null;
    return device.getCookData();
  },

  async recipe({ homey, query }) {
    return box(homey, query && query.id).getCookRecipe(String((query && query.rid) || ''));
  },

  async action({ homey, body }) {
    const device = box(homey, body && body.id);
    switch (body && body.action) {
      case 'day': return device.toggleCookDay(String(body.rid || ''), String(body.date || ''));
      case 'persons': return device.setPersons(body.persons);
      case 'cook': return device.cookingStarted(body.recipe);
      case 'read': return device.readStep({ recipe: body.recipe, step: body.step, text: body.text });
      case 'read_stop': return device.readStop();
      case 'timer': return device.startCookTimer({ minutes: body.minutes, recipe: body.recipe, step: body.step });
      case 'timer_stop': return device.stopCookTimer();
      default: throw new Error('Onbekende actie');
    }
  },
};
