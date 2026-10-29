import React from 'react';
import { View, Image } from '@react-pdf/renderer';
import { styles } from './PDFStyles';

export const PDFArtworkImage = ({ imageUrl, hasBakedFooter }) => {
  return (
    <View style={[styles.imageCol, hasBakedFooter && { justifyContent: 'flex-end', paddingBottom: 0 }]}>
      {imageUrl && <Image src={imageUrl} style={styles.artworkImage} />}
    </View>
  );
};
