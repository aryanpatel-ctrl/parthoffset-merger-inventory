import React from 'react';
import { Document, Page, View } from '@react-pdf/renderer';
import { styles } from './PDFStyles';
import { PDFHeader } from './PDFHeader';
import { PDFProductDetails } from './PDFProductDetails';
import { PDFArtworkImage } from './PDFArtworkImage';
import { PDFProcessRouting } from './PDFProcessRouting';
import { PDFPostPress } from './PDFPostPress';
import { PDFApprovalFooter } from './PDFApprovalFooter';

export const ArtworkPDFTemplate = ({ data }) => {
  const pages = data?.pages || [];
  
  return (
    <Document>
      {pages.map((page, index) => (
        <Page key={index} size="A4" orientation="landscape" style={styles.page}>
          <View style={styles.wrapper} wrap={false}>
            
            <PDFArtworkImage imageUrl={page.imageUrl} hasBakedFooter={page.hasBakedFooter} />
            
            <View style={styles.sidebarCol}>
              <PDFHeader 
                logoUrl={data?.document?.logoUrl} 
                versionNumber={data?.document?.version} 
              />
              
              <View style={styles.divider2px} />

              <PDFProductDetails product={data?.product} />
              
              <View style={styles.divider2px} />

              <PDFProcessRouting 
                title="FRONT PROCESS" 
                colors={data?.routing?.front?.colors || []} 
                special={data?.routing?.front?.special}
                finishing={data?.routing?.front?.finishing}
              />

              <PDFProcessRouting 
                title="BACK PROCESS" 
                colors={data?.routing?.back?.colors || []} 
                special={data?.routing?.back?.special}
                finishing={data?.routing?.back?.finishing}
              />

              <PDFPostPress postPress={data?.postPress} />
              
              <PDFApprovalFooter approval={data?.approval} />
            </View>
          </View>
        </Page>
      ))}
    </Document>
  );
};
