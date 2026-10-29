/**
 * Production Module
 * Handles artwork and job sheet preparation
 */

module.exports = {
  models: {
    ArtWork: require('./models/artWork.model'),
    JobSheetPreparation: require('./models/jobSheetPreparation.model'),
  },
  controllers: {
    artWorkController: require('./controllers/artWork.controller'),
    jobSheetPreparationController: require('./controllers/jobSheetPreparation.controller'),
  },
  services: {
    artWorkService: require('./services/artWork.service'),
    jobSheetPreparationService: require('./services/jobSheetPreparation.service'),
  },
};
