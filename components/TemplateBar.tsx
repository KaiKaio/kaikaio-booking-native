import React from 'react';
import { Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition } from 'react-native-reanimated';
import CategoryIcon from './CategoryIcon';
import { theme } from '../theme';
import type { BillTemplate } from '../services/billTemplates';

type TemplateBarProps = {
  templates: BillTemplate[];
  onPress: (tpl: BillTemplate) => void;
  onLongPress: (tpl: BillTemplate) => void;
};

const TemplateBar: React.FC<TemplateBarProps> = ({
  templates,
  onPress,
  onLongPress,
}) => {
  return (
    <Animated.View
      entering={FadeInDown.duration(250)}
      exiting={FadeOut.duration(200)}
      layout={LinearTransition.springify().damping(26).stiffness(260)}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.templateBar}
        contentContainerStyle={styles.templateBarContent}
      >
        {templates.map(tpl => (
          <Animated.View
            key={tpl.id}
            style={styles.templateChipWrap}
            entering={FadeIn.duration(200)}
            exiting={FadeOut.duration(150)}
          >
            <TouchableOpacity
              style={styles.templateChip}
              onPress={() => onPress(tpl)}
              onLongPress={() => onLongPress(tpl)}
            >
              <CategoryIcon icon={tpl.categoryIcon} size={14} color={theme.colors.primary} />
              <Text style={styles.templateChipText} numberOfLines={1}>
                {tpl.name} ¥{tpl.amount.toFixed(2)}
              </Text>
            </TouchableOpacity>
          </Animated.View>
        ))}
      </ScrollView>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  templateBar: {
    backgroundColor: theme.colors.background.paper,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    flexGrow: 0,
  },
  templateBarContent: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  templateChipWrap: {
    flexDirection: 'row',
  },
  templateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.background.primaryLight,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 8,
  },
  templateChipText: {
    fontSize: 12,
    color: theme.colors.primary,
    marginLeft: 4,
    maxWidth: 140,
  },
});

export default TemplateBar;
