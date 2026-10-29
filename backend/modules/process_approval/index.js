/**
 * Process Approval Module
 * Handles foils, emboss, die drawing, printing plate, coating plate, job card
 */

module.exports = {
  models: {
    Foils: require('./models/foils.model'),
    Emboss: require('./models/emboss.model'),
    DieDrawing: require('./models/dieDrawing.model'),
    PrintingPlate: require('./models/printingPlate.model'),
    CoatingPlate: require('./models/coatingPlate.model'),
    JobCardGenerate: require('./models/jobCardGenerate.model'),
  },
  controllers: {
    foilsController: require('./controllers/foils.controller'),
    embossController: require('./controllers/emboss.controller'),
    dieDrawingController: require('./controllers/dieDrawing.controller'),
    printingPlateController: require('./controllers/printingPlate.controller'),
    coatingPlateController: require('./controllers/coatingPlate.controller'),
    jobCardGenerateController: require('./controllers/jobCardGenerate.controller'),
  },
  services: {
    foilsService: require('./services/foils.service'),
    embossService: require('./services/emboss.service'),
    dieDrawingService: require('./services/dieDrawing.service'),
    printingPlateService: require('./services/printingPlate.service'),
    coatingPlateService: require('./services/coatingPlate.service'),
    jobCardGenerateService: require('./services/jobCardGenerate.service'),
  },
};
