import React from 'react';
import { View, Text } from '@react-pdf/renderer';

const breakLongWords = (text, maxChars = 48) => {
  if (!text) return '';
  return text.split(' ').map(word => {
    if (word.length <= maxChars) return word;
    const chunks = [];
    for (let i = 0; i < word.length; i += maxChars) {
      chunks.push(word.substring(i, i + maxChars));
    }
    return chunks.join('\n');
  }).join(' ');
};

export const PDFApprovalFooter = ({ approval }) => {
  if (!approval || !approval.decision) {
    return null; 
  }

  const decisionLabel = approval.decision; // e.g. "Approved", "Rejected", "Need Correction"
  const decisionColor = decisionLabel.toLowerCase().includes('approve') 
    ? '#059669' // green
    : decisionLabel.toLowerCase().includes('reject') 
      ? '#dc2626' // red
      : '#d97706'; // orange

  return (
    <View style={{ paddingHorizontal: 6, paddingVertical: 3, backgroundColor: '#ffffff' }}>
      <Text style={{ fontSize: 7.5, fontWeight: 'normal', color: '#828282', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 1 }}>
        DECISION
      </Text>
      <Text style={{ fontSize: 9.5, fontWeight: 'bold', color: decisionColor, textTransform: 'uppercase', marginBottom: 2 }}>
        {decisionLabel.toUpperCase()}
      </Text>
      
      {approval.notes && (
        <View style={{ marginTop: 1 }}>
          <Text style={{ fontSize: 7.5, fontWeight: 'normal', color: '#828282', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 1 }}>
            NOTES
          </Text>
          <Text style={{ 
            fontSize: approval.notes.length > 300 ? 8.2 : (approval.notes.length > 150 ? 8.5 : 9), 
            fontWeight: 'bold', 
            color: '#202020', 
            lineHeight: approval.notes.length > 300 ? 1.2 : (approval.notes.length > 150 ? 1.25 : 1.3)
          }}>
            {breakLongWords(approval.notes)}
          </Text>
        </View>
      )}
    </View>
  );
};
