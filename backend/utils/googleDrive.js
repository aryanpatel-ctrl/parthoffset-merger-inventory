let google = null;
try {
  ({ google } = require('googleapis'));
} catch (e) {
  // Dependency may be intentionally omitted in some deployments.
  // Keep the server bootable; Drive features will be disabled.
  google = null;
}
const path = require('path');
const fs = require('fs');
const logger = require('../core/utils/logger');

// Path to your service account key file
const KEY_FILE_PATH = path.join(__dirname, '../config/google-drive-key.json');

class GoogleDriveService {
  constructor() {
    this.drive = null;
    this.init();
  }

  init() {
    try {
      if (!google) {
        logger.warn("googleapis module not installed. Drive features will be disabled.");
        return;
      }

      if (!fs.existsSync(KEY_FILE_PATH)) {
        logger.warn('Google Drive Service Account key not found at config/google-drive-key.json. Drive features will be disabled.');
        return;
      }

      const auth = new google.auth.GoogleAuth({
        keyFile: KEY_FILE_PATH,
        scopes: ['https://www.googleapis.com/auth/drive'],
      });

      this.drive = google.drive({ version: 'v3', auth });
      logger.info('Google Drive Service initialized successfully.');
    } catch (error) {
      logger.error('Failed to initialize Google Drive Service:', error);
    }
  }

  /**
   * List and filter files from a folder based on version
   * @param {string} folderUrlOrId 
   * @param {number} version 
   * @returns {Promise<string[]>}
   */
  async getVersionFiles(folderUrlOrId, version) {
    if (!this.drive) return [];

    try {
      const folderIdMatch = folderUrlOrId.match(/folders\/([a-zA-Z0-9_-]+)/);
      const folderId = folderIdMatch ? folderIdMatch[1] : folderUrlOrId;

      const query = `'${folderId}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = 'application/pdf')`;
      const response = await this.drive.files.list({
        q: query,
        fields: 'files(id, name, webViewLink)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      const files = response.data.files || [];
      
      // Strict version filtering: Only pick files that contain "V{version}" in the name
      // Example: "Artwork_V3.jpg" or "V3-1.png"
      const versionTag = `V${version}`;
      const filteredFiles = files.filter(f => {
        const name = f.name.toUpperCase();
        // Avoid matching "V30" when looking for "V3"
        const versionPattern = new RegExp(`V${version}([^0-9]|$)`, 'i');
        return versionPattern.test(name) && !name.includes('_CHANGED');
      });

      // If no version-specific files found, fallback to all images but log warning
      if (filteredFiles.length === 0 && files.length > 0) {
        logger.warn(`No files found with version tag ${versionTag} in folder ${folderId}.`);
        return files.map(f => f.webViewLink);
      }

      logger.info(`Drive Sync: Found ${filteredFiles.length} files matching ${versionTag}`);
      return filteredFiles.map(f => f.webViewLink);
    } catch (error) {
      logger.error('Error fetching files from Google Drive:', error);
      return [];
    }
  }

  /**
   * Upload a file to a specific folder
   * @param {string} folderUrlOrId 
   * @param {string} filePath - Path to local file
   * @param {string} fileName - Destination file name
   * @returns {Promise<string>} - Web view link
   */
  async uploadFile(folderUrlOrId, filePath, fileName) {
    if (!this.drive) return null;

    try {
      const folderIdMatch = folderUrlOrId.match(/folders\/([a-zA-Z0-9_-]+)/);
      const folderId = folderIdMatch ? folderIdMatch[1] : folderUrlOrId;
      
      logger.info(`Uploading to Google Drive Folder ID: ${folderId}`);

      const fileMetadata = {
        name: fileName,
        parents: [folderId],
      };

      const media = {
        mimeType: 'image/jpeg',
        body: fs.createReadStream(filePath),
      };

      const response = await this.drive.files.create({
        resource: fileMetadata,
        media: media,
        fields: 'id, webViewLink',
        supportsAllDrives: true, // Crucial for Service Accounts in shared folders
        keepRevisionForever: true
      });

      try {
        await this.drive.permissions.create({
          fileId: response.data.id,
          requestBody: {
            role: 'reader',
            type: 'anyone',
          },
          supportsAllDrives: true,
        });
      } catch (permissionError) {
        logger.warn(`File uploaded, but Drive sharing permission could not be applied for ${fileName}: ${permissionError.message}`);
      }

      logger.info(`File uploaded to Google Drive: ${fileName}`);
      return response.data.webViewLink;
    } catch (error) {
      logger.error('Error uploading file to Google Drive:', error);
      return null;
    }
  }

  /**
   * Download a Google Drive file using the service account.
   * @param {string} fileId
   * @returns {Promise<{ buffer: Buffer, mimeType: string }|null>}
   */
  async downloadFile(fileId, forceThumbnail = false) {
    if (!this.drive || !fileId) return null;

    try {
      const metadata = await this.drive.files.get({
        fileId,
        fields: 'mimeType, thumbnailLink',
        supportsAllDrives: true,
      });

      if (forceThumbnail && metadata.data.mimeType === 'application/pdf' && metadata.data.thumbnailLink) {
        try {
          const highResThumbUrl = metadata.data.thumbnailLink.replace(/=s\d+/, '=s3000');
          const axios = require('axios');
          const thumbResponse = await axios.get(highResThumbUrl, { responseType: 'arraybuffer' });
          return {
            buffer: Buffer.from(thumbResponse.data),
            mimeType: 'image/jpeg',
          };
        } catch (thumbErr) {
          logger.error('Failed to fetch high-res thumbnail for PDF, falling back to raw download', thumbErr);
        }
      }

      const response = await this.drive.files.get(
        {
          fileId,
          alt: 'media',
          supportsAllDrives: true,
        },
        { responseType: 'arraybuffer' }
      );

      return {
        buffer: Buffer.from(response.data),
        mimeType: metadata.data.mimeType || 'image/jpeg',
      };
    } catch (error) {
      logger.error('Error downloading file from Google Drive:', error);
      return null;
    }
  }
}

module.exports = new GoogleDriveService();
