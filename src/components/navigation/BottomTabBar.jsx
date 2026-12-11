import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, typography, borderRadius, shadows } from '../../constants/layout';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';

export const TABS = [
  {
    key: 'home',
    labelKey: 'tabHome',
    iconActive: 'home',
    iconInactive: 'home-outline',
  },
  {
    key: 'apiary',
    labelKey: 'tabApiary',
    iconActive: 'grid',
    iconInactive: 'grid-outline',
  },
  {
    key: 'schemes',
    labelKey: 'tabSchemes',
    iconActive: 'ribbon',
    iconInactive: 'ribbon-outline',
  },
  {
    key: 'profile',
    labelKey: 'tabProfile',
    iconActive: 'person',
    iconInactive: 'person-outline',
  },
];

export function BottomTabBar({ activeTab = 'home', onTabPress, bottomInset = 0 }) {
  const { t } = useLanguage();
  const { currentUser, userProfile } = useAuth();
  const profilePhotoUrl = currentUser?.photoUrl || userProfile?.photoUrl || null;

  return (
    <View style={[styles.container, { paddingBottom: Math.max(bottomInset, 12) }]}>
      <View style={styles.tabBar}>
        {TABS.map((tab) => {
          const isActive = activeTab === tab.key;
          const showAvatar = tab.key === 'profile' && Boolean(profilePhotoUrl);
          return (
            <TouchableOpacity
              key={tab.key}
              activeOpacity={0.75}
              onPress={() => onTabPress && onTabPress(tab.key)}
              style={styles.tabButton}
            >
              <View style={[styles.iconWrapper, isActive && styles.iconWrapperActive]}>
                {showAvatar ? (
                  <Image
                    source={{ uri: profilePhotoUrl }}
                    style={[
                      styles.profileTabAvatar,
                      isActive && styles.profileTabAvatarActive,
                    ]}
                  />
                ) : (
                  <Ionicons
                    name={isActive ? tab.iconActive : tab.iconInactive}
                    size={21}
                    color={isActive ? colors.primaryDark : colors.textSecondary}
                  />
                )}
              </View>
              <Text
                style={[
                  styles.tabLabel,
                  {
                    color: isActive ? colors.primaryDark : colors.textSecondary,
                    fontWeight: isActive ? typography.weight.bold : typography.weight.medium,
                  },
                ]}
              >
                {t(tab.labelKey)}
              </Text>
              {isActive && <View style={styles.activeDot} />}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceBorder,
    paddingTop: spacing.xs + 3,
    ...shadows.tabBar,
  },
  tabBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
  },
  tabButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 3,
  },
  iconWrapper: {
    width: 44,
    height: 30,
    borderRadius: borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  iconWrapperActive: {
    backgroundColor: colors.backgroundSecondary,
  },
  profileTabAvatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: colors.textSecondary,
  },
  profileTabAvatarActive: {
    borderColor: colors.primaryDark,
    borderWidth: 2,
  },
  activeDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.primaryDark,
    marginTop: 2,
  },
  tabLabel: {
    fontSize: typography.size.xs - 1,
    letterSpacing: 0.1,
  },
});

export default BottomTabBar;
