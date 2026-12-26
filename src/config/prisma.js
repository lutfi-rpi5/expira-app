const { PrismaClient } = require('@prisma/client');

let prisma;
if (!global.__expiraPrisma) {
  global.__expiraPrisma = new PrismaClient();
}
prisma = global.__expiraPrisma;

module.exports = prisma;
